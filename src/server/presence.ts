import { blockedAmong, getContactIds } from "./chat-service";

// Open connections per user. Single-process only; horizontal scaling needs a Redis adapter.
const store = globalThis as unknown as { __chatPresence?: Map<string, number> };
const connectionCounts = (store.__chatPresence ??= new Map<string, number>());

export const isOnline = (userId: string) => (connectionCounts.get(userId) ?? 0) > 0;

/** Increments the connection count; returns true if the user just came online. */
export function connect(userId: string) {
  const count = (connectionCounts.get(userId) ?? 0) + 1;
  connectionCounts.set(userId, count);
  return count === 1;
}

/** Decrements the connection count; returns true if the user just went offline. */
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
 * Who may see this user's presence: people sharing at least one conversation with no block between them.
 * A stranger must not be able to track when someone is online.
 */
export async function presenceAudience(userId: string) {
  const contacts = await getContactIds(userId);
  const blocked = await blockedAmong(userId, contacts);
  return contacts.filter((id) => !blocked.has(id));
}

export async function presenceSnapshot(userId: string) {
  return (await presenceAudience(userId)).filter(isOnline);
}
