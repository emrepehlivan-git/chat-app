import type { MessageEnvelope } from "@/lib/types";

export type MemberKey = { userId: string; keyId: string | null };

/**
 * Zarf tam olarak bu kişilere, güncel anahtarlarıyla şifrelenmiş olmalı; yoksa biri mesajı okuyamaz veya
 * görmemesi gereken biri okur. Şifrelemenin güvenliği istemcidedir; bu denetim bozuk ya da fazla alıcılı
 * zarfın geri dönüşü olmadan kaydedilmesini önler.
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
