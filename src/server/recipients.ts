import type { MessageEnvelope } from "@/lib/types";

export type MemberKey = { userId: string; keyId: string | null };

/**
 * The envelope must be encrypted for exactly these people with their current keys; otherwise someone
 * cannot read the message, or someone who should not see it can. Encryption security lives in the
 * client; this check keeps a broken or over-addressed envelope from being stored irreversibly.
 */
export function recipientsCurrent(envelope: MessageEnvelope, members: MemberKey[], senderId: string) {
  const currentKeys = new Map(members.map((m) => [m.userId, m.keyId]));
  return (
    envelope.senderKeyId === currentKeys.get(senderId) &&
    envelope.recipients.length === members.length &&
    new Set(envelope.recipients.map((r) => r.userId)).size === members.length &&
    envelope.recipients.every((r) => currentKeys.get(r.userId) === r.keyId)
  );
}
