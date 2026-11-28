import { blockedAmong, getContactIds } from "./chat-service";

// Kullanıcı başına açık bağlantı sayısı. Tek süreçlik; yatay ölçeklemede Redis adapter gerekir.
const store = globalThis as unknown as { __chatPresence?: Map<string, number> };
const connectionCounts = (store.__chatPresence ??= new Map<string, number>());

export const isOnline = (userId: string) => (connectionCounts.get(userId) ?? 0) > 0;

/** Bağlantı sayısını artırır; kullanıcı yeni çevrimiçi olduysa true döner. */
export function connect(userId: string) {
  const count = (connectionCounts.get(userId) ?? 0) + 1;
  connectionCounts.set(userId, count);
  return count === 1;
}

/** Bağlantı sayısını azaltır; kullanıcı çevrimdışı olduysa true döner. */
export function disconnect(userId: string) {
  const remaining = (connectionCounts.get(userId) ?? 1) - 1;
  if (remaining > 0) {
    connectionCounts.set(userId, remaining);
    return false;
  }
  connectionCounts.delete(userId);
  return true;
}

/**
 * Çevrimiçi bilgisini görebilecek kişiler: en az bir sohbeti paylaşan ve aralarında engel olmayanlar.
 * Tanımadığı biri kullanıcının ne zaman çevrimiçi olduğunu izleyemesin.
 */
export async function presenceAudience(userId: string) {
  const contacts = await getContactIds(userId);
  const blocked = await blockedAmong(userId, contacts);
  return contacts.filter((id) => !blocked.has(id));
}

export async function presenceSnapshot(userId: string) {
  return (await presenceAudience(userId)).filter(isOnline);
}
