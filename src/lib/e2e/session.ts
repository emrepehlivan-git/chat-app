import { api } from "@/lib/api-client";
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

/** Tarayıcıdaki şifreleme oturumu: açık kimlik, kişi anahtarları ve anahtar güven kararları. */

let identity: Identity | null = null;
// Sunucudan gelen ve kimliği doğrulanan anahtarlar. Düz metin önbelleklenmez; o yalnızca Query belleğindedir.
const directory = new Map<string, KeyBundle[]>();

export const setActiveIdentity = (next: Identity) => {
  identity = next;
  directory.clear();
};
export const getActiveIdentity = () => identity;

function requireIdentity() {
  if (!identity) throw new Error("Şifreleme anahtarı açık değil.");
  return identity;
}

/** Çıkışta çağrılır; sonraki girişte kimlik hesap şifresiyle sunucudaki yedekten geri gelir. */
export async function closeSession(userId: string) {
  identity = null;
  directory.clear();
  await deleteIdentity(userId);
}

export const forgetKeys = (userId: string) => directory.delete(userId);

async function fetchKeys(userIds: string[]) {
  if (userIds.length === 0) return;
  const bundles = await api.keys(userIds);
  // Anahtar kimliği tutmayan kayıt sunucunun hatası veya sahteciliğidir; yok sayılır.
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
 * Kişilerin anahtarlarını hazırlar. Yeni anahtar otomatik kabul edilir, mesajlaşma durmaz; ama daha önce
 * başka anahtarı görülmüş kişi için sohbette bildirim çıkar ve doğrulama sıfırlanır.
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

  // Önbellekte olmayan bir anahtarla imzalanmış mesaj, gönderenin yeni anahtarı demektir.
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
  /** missing: henüz şifrelemeyi açmadı, yani hesabına uygulama güncellendikten sonra girmedi. */
  status: "ok" | "verified" | "missing";
  /** Anahtar değişti; sohbette bildirim gösterilir. */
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
  // Anahtarı olmayan kişiye şifrelenemez; düz metne de geri düşülmez.
  if (states.some((s) => s.status === "missing")) {
    throw new KeysBlockedError("Bir üye henüz şifrelemeyi etkinleştirmedi.");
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
