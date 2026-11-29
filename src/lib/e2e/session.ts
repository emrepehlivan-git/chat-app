import { api } from "@/lib/api-client";
import { t } from "@/lib/i18n";
import type {
  ChatMessage,
  ConversationSummary,
  KeyBundle,
  MessageContent,
  MessageEnvelope,
  MessagePage,
  WireConversationSummary,
  WireMessage,
} from "@/lib/types";
import { decodeContent, encodeContent } from "./content";
import { decryptMessage, encryptMessage, type Identity, isValidBundle, safetyNumber } from "./crypto";
import { deleteIdentity, type KeyPin, loadPins, savePin } from "./store";

/** In-browser encryption session: the unlocked identity, contacts' keys and key trust decisions. */

let identity: Identity | null = null;
// Keys fetched from the server with verified ids. Plaintext is never cached here; it lives only in Query memory.
const directory = new Map<string, KeyBundle[]>();

export const setActiveIdentity = (next: Identity) => {
  identity = next;
  directory.clear();
};
export const getActiveIdentity = () => identity;

function requireIdentity() {
  if (!identity) throw new Error("Encryption key is not unlocked.");
  return identity;
}

/** Called on sign-out; on the next sign-in the identity is restored from the server backup with the account password. */
export async function closeSession(userId: string) {
  identity = null;
  directory.clear();
  await deleteIdentity(userId);
}

export const forgetKeys = (userId: string) => directory.delete(userId);

async function fetchKeys(userIds: string[]) {
  if (userIds.length === 0) return;
  const bundles = await api.keys(userIds);
  // A record whose key id does not match is a server error or a forgery; ignore it.
  const valid = await Promise.all(bundles.map(isValidBundle));
  const accepted = bundles.filter((_, index) => valid[index]);
  for (const id of userIds) {
    directory.set(
      id,
      accepted.filter((bundle) => bundle.userId === id),
    );
  }
}

/**
 * Prepares contacts' keys. A new key is accepted automatically and messaging does not stop, but for
 * someone whose different key was seen before, a notice appears in the chat and verification resets.
 */
async function resolveUsers(userIds: string[], force: boolean) {
  const me = requireIdentity();
  await fetchKeys(force ? userIds : userIds.filter((id) => !directory.has(id)));

  const pins = new Map((await loadPins(me.userId)).map((pin) => [pin.userId, pin]));
  for (const id of userIds) {
    const current = directory.get(id)?.find((bundle) => bundle.current);
    if (!current) continue;
    const seen = pins.get(id);
    if (seen?.keyId === current.keyId) continue;
    const pin: KeyPin = {
      ownerId: me.userId,
      userId: id,
      keyId: current.keyId,
      verified: false,
      keyChanged: Boolean(seen),
    };
    pins.set(id, pin);
    await savePin(pin);
  }
  return pins;
}

async function decryptBatch(wires: WireMessage[]): Promise<ChatMessage[]> {
  const me = requireIdentity();
  const encrypted = wires.filter(
    (wire): wire is WireMessage & { envelope: MessageEnvelope } => wire.envelope !== null,
  );
  const senders = [...new Set(encrypted.map((wire) => wire.senderId))].filter((id) => id !== me.userId);

  // A message signed with a key we do not have means the sender has a new key.
  const hasKey = (wire: WireMessage & { envelope: MessageEnvelope }) =>
    directory.get(wire.senderId)?.some((bundle) => bundle.keyId === wire.envelope.senderKeyId);
  const stale = new Set(
    encrypted
      .filter((wire) => wire.senderId !== me.userId && directory.has(wire.senderId) && !hasKey(wire))
      .map((wire) => wire.senderId),
  );
  await fetchKeys([...stale]);
  await resolveUsers(senders, false);

  return Promise.all(
    wires.map(async (wire): Promise<ChatMessage> => {
      const base = {
        id: wire.id,
        conversationId: wire.conversationId,
        senderId: wire.senderId,
        clientId: wire.clientId,
        createdAt: wire.createdAt,
        forwarded: false,
        attachments: [],
        replyTo: null,
        edited: false,
        reactions: wire.reactions ?? [],
      };
      if (wire.deletedAt) return { ...base, body: "", security: "deleted" };
      if (!wire.envelope) return { ...base, body: wire.body ?? "", security: "legacy" };

      const own = wire.senderId === me.userId;
      const signingKey = own
        ? wire.envelope.senderKeyId === me.keyId
          ? me.signingKey
          : undefined
        : directory.get(wire.senderId)?.find((bundle) => bundle.keyId === wire.envelope?.senderKeyId)
            ?.signingKey;
      if (!signingKey) return { ...base, body: "", security: "failed" };

      try {
        const plaintext = await decryptMessage(
          wire.envelope,
          { conversationId: wire.conversationId, senderId: wire.senderId, clientId: wire.clientId },
          me,
          signingKey,
        );
        const { text, forwarded, attachments, replyTo, edited } = decodeContent(wire.envelope.v, plaintext);
        return {
          ...base,
          body: text,
          forwarded,
          attachments,
          replyTo: replyTo ?? null,
          edited: Boolean(edited),
          security: "encrypted",
        };
      } catch {
        return { ...base, body: "", security: "failed" };
      }
    }),
  );
}

export async function decryptWireMessage(wire: WireMessage) {
  const [message] = await decryptBatch([wire]);
  return message;
}

export async function fetchConversations(): Promise<ConversationSummary[]> {
  const list: WireConversationSummary[] = await api.conversations();
  const last = await decryptBatch(list.flatMap((c) => (c.lastMessage ? [c.lastMessage] : [])));
  const byId = new Map(last.map((message) => [message.id, message]));
  return list.map((c) => ({ ...c, lastMessage: c.lastMessage ? (byId.get(c.lastMessage.id) ?? null) : null }));
}

export async function fetchMessages(
  conversationId: string,
  before?: number,
  signal?: AbortSignal,
  limit?: number,
): Promise<MessagePage> {
  const page = await api.messages(conversationId, before, signal, limit);
  return { messages: await decryptBatch(page.messages), nextCursor: page.nextCursor };
}

export type MemberKeyState = {
  userId: string;
  /** missing: has not enabled encryption yet, i.e. has not signed in since the app was updated. */
  status: "ok" | "verified" | "missing";
  /** The key changed; a notice is shown in the chat. */
  keyChanged?: boolean;
  bundle?: KeyBundle;
  safetyNumber?: string;
};

export async function loadMemberKeys(memberIds: string[], force = true): Promise<MemberKeyState[]> {
  const me = requireIdentity();
  const others = memberIds.filter((id) => id !== me.userId);
  const pins = await resolveUsers(others, force);
  return Promise.all(
    others.map(async (userId): Promise<MemberKeyState> => {
      const bundle = directory.get(userId)?.find((b) => b.current);
      if (!bundle) return { userId, status: "missing" };
      const pin = pins.get(userId);
      return {
        userId,
        status: pin?.verified ? "verified" : "ok",
        keyChanged: pin?.keyChanged,
        bundle,
        safetyNumber: await safetyNumber(me, bundle),
      };
    }),
  );
}

export class KeysBlockedError extends Error {}

export async function encryptForConversation(
  conversationId: string,
  memberIds: string[],
  clientId: string,
  content: MessageContent,
  force: boolean,
) {
  const me = requireIdentity();
  const states = await loadMemberKeys(memberIds, force);
  // Cannot encrypt for someone without a key, and never falls back to plain text.
  if (states.some((s) => s.status === "missing")) {
    throw new KeysBlockedError(t.e2e.memberMissingKey);
  }
  const recipients = [
    me,
    ...states.map((s) => s.bundle).filter((bundle): bundle is KeyBundle => Boolean(bundle)),
  ];
  return encryptMessage(encodeContent(content), { conversationId, senderId: me.userId, clientId }, me, recipients);
}

async function updatePin(userId: string, change: (pin: KeyPin) => KeyPin) {
  const me = requireIdentity();
  const pin = (await loadPins(me.userId)).find((p) => p.userId === userId);
  if (pin) await savePin(change(pin));
}

export const setVerified = (userId: string, verified: boolean) =>
  updatePin(userId, (pin) => ({ ...pin, verified, keyChanged: false }));

export const dismissKeyNotice = (userId: string) => updatePin(userId, (pin) => ({ ...pin, keyChanged: false }));
