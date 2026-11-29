import { eq, inArray } from "drizzle-orm";
import webpush from "web-push";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { logger } from "@/lib/logger";
import { onlineAmong } from "./presence";

const log = logger.child("push");

const publicKey = process.env.VAPID_PUBLIC_KEY;
const privateKey = process.env.VAPID_PRIVATE_KEY;
const subject = process.env.VAPID_SUBJECT || process.env.BETTER_AUTH_URL || "http://localhost:3000";

export const pushEnabled = Boolean(publicKey && privateKey);
export const vapidPublicKey = publicKey ?? null;

if (pushEnabled) webpush.setVapidDetails(subject, publicKey!, privateKey!);

/** Notifications carry no message content (the server cannot read it), only names the server already knows. */
export type PushPayload = { title: string; body: string; conversationId: string };

export async function saveSubscription(
  userId: string,
  sessionId: string,
  input: { endpoint: string; p256dh: string; auth: string },
) {
  await db
    .insert(pushSubscriptions)
    .values({ userId, sessionId, ...input })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, sessionId, p256dh: input.p256dh, auth: input.auth },
    });
}

export async function removeSubscription(userId: string, endpoint: string) {
  const rows = await db
    .select({ id: pushSubscriptions.id, userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint));
  const own = rows.filter((r) => r.userId === userId).map((r) => r.id);
  if (own.length > 0) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, own));
}

/** Sends to users with no open connection; a browser with an open tab shows the notification itself. */
export async function notifyOffline(userIds: string[], payload: PushPayload) {
  if (!pushEnabled) return;
  const online = await onlineAmong(userIds);
  const targets = userIds.filter((id) => !online.has(id));
  if (targets.length === 0) return;

  const subscriptions = await db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, targets));
  const body = JSON.stringify(payload);
  const expired: string[] = [];

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          { TTL: 60 * 60 * 24, urgency: "high", topic: payload.conversationId.replace(/-/g, "").slice(0, 32) },
        );
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        // The browser revoked the subscription; stop trying.
        if (status === 404 || status === 410) expired.push(sub.id);
        else log.warn("Push notification failed", { status, userId: sub.userId });
      }
    }),
  );
  if (expired.length > 0) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, expired));
}
