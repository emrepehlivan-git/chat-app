import { conversationTitle } from "./format";
import { t } from "./i18n";
import type { ConversationSummary } from "./types";

/**
 * Accent- and case-insensitive search using the locale's folding table, so a query typed without
 * diacritics still matches. Messages are encrypted, so search only ever runs in the client.
 */
const { from: FOLD_FROM, to: FOLD_TO } = t.searchFold;
const FOLD_MAP = new Map([...FOLD_FROM].map((char, i) => [char, FOLD_TO[i]]));
const FOLD_PATTERN = new RegExp(`[${FOLD_FROM}]`, "g");

export const foldText = (text: string) => text.replace(FOLD_PATTERN, (char) => FOLD_MAP.get(char) ?? char).toLowerCase();

export const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/** Splits text into matching and non-matching parts. Folding preserves length, so indices are valid in the original. */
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

/** Matches the conversation title or another member's name or username; our own name must not match every chat. */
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
