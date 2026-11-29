import { api } from "./api-client";
import { t } from "./i18n";

/**
 * Browser notifications, in two layers:
 * - With a tab open: the incoming message is decrypted on this device and shown (optionally with a preview).
 * - With no tab open: the server sends a Web Push. It cannot read the content, so it only says
 *   "<sender>: new message". Push works when VAPID keys are configured on the server.
 */

export type NotificationSettings = { enabled: boolean; preview: boolean };

const SETTINGS_KEY = "chat.notifications";
const DEFAULTS: NotificationSettings = { enabled: false, preview: true };
export const OPEN_CONVERSATION_EVENT = "chat:open-conversation";

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window;
export const pushSupported = () =>
  notificationsSupported() && "serviceWorker" in navigator && "PushManager" in window && window.isSecureContext;

export function loadSettings(): NotificationSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(settings: NotificationSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage may be disabled in a private window; the setting then lasts for this session only.
  }
}

/** Shows a notification unless the tab is visible with this conversation open. */
export function notifyMessage(input: { conversationId: string; title: string; text: string }) {
  if (!notificationsSupported() || Notification.permission !== "granted") return;
  const settings = loadSettings();
  if (!settings.enabled) return;
  const viewing = document.visibilityState === "visible" && window.location.pathname === `/chat/${input.conversationId}`;
  if (viewing) return;

  const notification = new Notification(input.title, {
    body: settings.preview ? input.text : t.push.newMessage,
    tag: input.conversationId,
    icon: "/icon.svg",
  });
  notification.onclick = () => {
    window.focus();
    window.dispatchEvent(new CustomEvent(OPEN_CONVERSATION_EVENT, { detail: input.conversationId }));
    notification.close();
  };
}

function urlBase64ToBuffer(value: string) {
  const padded = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

async function registration() {
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

/** Asks for permission and, where supported, creates a push subscription so notifications arrive with no tab open. */
export async function enableNotifications(): Promise<{ ok: boolean; push: boolean; error?: string }> {
  if (!notificationsSupported()) return { ok: false, push: false, error: t.notifications.unsupported };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, push: false, error: t.notifications.permissionDenied };
  }
  saveSettings({ ...loadSettings(), enabled: true });

  if (!pushSupported()) return { ok: true, push: false };
  try {
    const config = await api.pushConfig();
    if (!config.enabled || !config.publicKey) return { ok: true, push: false };
    const reg = await registration();
    const existing = await reg.pushManager.getSubscription();
    const subscription =
      existing ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBuffer(config.publicKey) }));
    await api.pushSubscribe(subscription.toJSON());
    return { ok: true, push: true };
  } catch {
    // In-tab notifications still work without push.
    return { ok: true, push: false };
  }
}

/** Turns notifications off; the push subscription is removed from both the browser and the server. */
export async function disableNotifications() {
  saveSettings({ ...loadSettings(), enabled: false });
  await dropPushSubscription();
}

/** Called on sign-out: this device must stop receiving this account's notifications. */
export async function dropPushSubscription() {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const subscription = await reg?.pushManager.getSubscription();
    if (!subscription) return;
    await api.pushUnsubscribe(subscription.endpoint).catch(() => undefined);
    await subscription.unsubscribe();
  } catch {
    // If the session is already gone, its server-side subscription was deleted with it.
  }
}

export async function hasPushSubscription() {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return Boolean(await reg?.pushManager.getSubscription());
}
