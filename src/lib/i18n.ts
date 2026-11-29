import { tr } from "@/locales/tr";

/**
 * Active locale. Every user-facing string lives in src/locales/; nothing else in the codebase contains
 * display text. Parameterised entries are functions so their arguments are type-checked.
 */
export const t = tr;

/** BCP 47 tag used for Intl date, number and collation formatting. */
export const LOCALE = tr.locale;

export type Messages = typeof tr;
