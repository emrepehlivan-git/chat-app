import { isInlineImage } from "./attachments";
import { LOCALE, t } from "./i18n";
import type { ChatMessage, ConversationSummary, PublicUser } from "./types";

const timeFormat = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const shortDate = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" });
const longDate = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", year: "numeric" });

export const formatTime = (iso: string) => timeFormat.format(new Date(iso));

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

function dayDifference(iso: string) {
  return Math.round((startOfDay(new Date()) - startOfDay(new Date(iso))) / 86_400_000);
}

export function formatListTime(iso: string) {
  const diff = dayDifference(iso);
  if (diff === 0) return formatTime(iso);
  if (diff === 1) return t.time.yesterday;
  return shortDate.format(new Date(iso));
}

export function formatDay(iso: string) {
  const diff = dayDifference(iso);
  if (diff === 0) return t.time.today;
  if (diff === 1) return t.time.yesterday;
  return longDate.format(new Date(iso));
}

export const isSameDay = (a: string, b: string) => startOfDay(new Date(a)) === startOfDay(new Date(b));

const sizeFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${sizeFormat.format(bytes / 1024)} KB`;
  return `${sizeFormat.format(bytes / (1024 * 1024))} MB`;
}

/** One-line summary for the conversation list and the forward dialog. */
export function messagePreview(message: ChatMessage) {
  if (message.security === "deleted") return t.preview.deleted;
  if (message.security === "failed") return t.preview.failed;
  if (message.body) return message.body;
  const { attachments } = message;
  if (attachments.length > 1) return t.preview.files(attachments.length);
  if (attachments.length === 1) return isInlineImage(attachments[0]) ? t.preview.photo : attachments[0].name;
  return "";
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2);
  return letters.toLocaleUpperCase(LOCALE);
}

export function otherMember(conversation: ConversationSummary, myId: string): PublicUser | undefined {
  return conversation.members.find((m) => m.id !== myId);
}

export function conversationTitle(conversation: ConversationSummary, myId: string) {
  if (conversation.type === "group") return conversation.name ?? t.conversation.groupFallback;
  // In a direct conversation a missing other member means they deleted their account.
  return otherMember(conversation, myId)?.displayName ?? t.conversation.deletedAccount;
}

/** crypto.randomUUID only exists in secure contexts; keep working when opened over plain HTTP on a LAN. */
export function newClientId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
