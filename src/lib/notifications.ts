import { api } from "./api-client";

/**
 * Tarayıcı bildirimleri. İki katman vardır:
 * - Sekme açıkken: gelen mesaj bu cihazda çözülür ve (istenirse) önizlemesiyle gösterilir.
 * - Hiç açık sekme yokken: sunucu Web Push gönderir. Sunucu içeriği bilmediği için yalnızca
 *   "Ahmet: Yeni mesaj" yazar. Push, sunucuda VAPID anahtarları tanımlıysa çalışır.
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
    // Gizli pencerede depolama kapalı olabilir; ayar yalnızca bu oturumda geçerli kalır.
  }
}

/** Sekme görünür değilse veya başka bir sohbet açıksa bildirim gösterir. */
export function notifyMessage(input: { conversationId: string; title: string; text: string }) {
  if (!notificationsSupported() || Notification.permission !== "granted") return;
  const settings = loadSettings();
  if (!settings.enabled) return;
  const viewing = document.visibilityState === "visible" && window.location.pathname === `/chat/${input.conversationId}`;
  if (viewing) return;

  const notification = new Notification(input.title, {
    body: settings.preview ? input.text : "Yeni mesaj",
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

/** İzin ister, açık sekme yokken de bildirim gelsin diye (destekleniyorsa) push aboneliği oluşturur. */
export async function enableNotifications(): Promise<{ ok: boolean; push: boolean; error?: string }> {
  if (!notificationsSupported()) return { ok: false, push: false, error: "Bu tarayıcı bildirimleri desteklemiyor." };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, push: false, error: "Bildirim izni verilmedi. Tarayıcı ayarlarından açabilirsiniz." };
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
    // Push olmadan da sekme içi bildirimler çalışır.
    return { ok: true, push: false };
  }
}

/** Bildirimleri kapatır; push aboneliği hem tarayıcıdan hem sunucudan silinir. */
export async function disableNotifications() {
  saveSettings({ ...loadSettings(), enabled: false });
  await dropPushSubscription();
}

/** Çıkışta çağrılır: bu cihaz artık bu hesabın bildirimlerini almasın. */
export async function dropPushSubscription() {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const subscription = await reg?.pushManager.getSubscription();
    if (!subscription) return;
    await api.pushUnsubscribe(subscription.endpoint).catch(() => undefined);
    await subscription.unsubscribe();
  } catch {
    // Oturum zaten kapandıysa sunucudaki kayıt oturumla birlikte silinmiştir.
  }
}

export async function hasPushSubscription() {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return Boolean(await reg?.pushManager.getSubscription());
}
