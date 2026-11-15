import { conversationTitle } from "./format";
import type { ConversationSummary } from "./types";

/**
 * Türkçe karakter ve büyük/küçük harf duyarsız arama: "isik" hem "Işık" hem "IŞIK" ile eşleşir.
 * Mesajlar şifreli olduğu için arama yalnızca istemcide çalışır.
 */
const FOLD_FROM = "İIıŞşĞğÇçÖöÜü";
const FOLD_TO = "iiissggccoouu";

const FOLD_MAP = new Map([...FOLD_FROM].map((char, i) => [char, FOLD_TO[i]]));

export const foldText = (text: string) =>
  text.replace(/[İIıŞşĞğÇçÖöÜü]/g, (char) => FOLD_MAP.get(char) ?? char).toLowerCase();

export const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/** Metni eşleşen ve eşleşmeyen parçalara böler. Katlama uzunluğu korur, indisler özgün metinde de geçerlidir. */
export function splitMatches(text: string, term: string) {
  const needle = foldText(term);
  if (!needle) return [{ text, match: false }];

  const haystack = foldText(text);
  const parts: { text: string; match: boolean }[] = [];
  let cursor = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, cursor)) {
    if (at > cursor) parts.push({ text: text.slice(cursor, at), match: false });
    parts.push({ text: text.slice(at, at + needle.length), match: true });
    cursor = at + needle.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}

/** Sohbet adı veya diğer üyelerin adı ya da kullanıcı adıyla eşleşir; kendi adımız her sohbeti getirmesin. */
export function conversationMatches(conversation: ConversationSummary, myId: string, term: string) {
  const needle = foldText(term);
  if (!needle) return true;
  if (foldText(conversationTitle(conversation, myId)).includes(needle)) return true;
  return conversation.members.some(
    (member) =>
      member.id !== myId &&
      (foldText(member.displayName).includes(needle) || foldText(member.username).includes(needle)),
  );
}
