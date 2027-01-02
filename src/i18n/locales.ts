/** The languages of the app. A further one needs an entry here and its folder in `messages/`. */
export const LOCALES = [
  { code: "de", name: "Deutsch" },
  { code: "en", name: "English" },
] as const;

export type Locale = (typeof LOCALES)[number]["code"];

/** The language the texts are written in first. */
export const SOURCE_LOCALE: Locale = "de";
/** Stands in for a text that a language does not have. */
export const FALLBACK_LOCALE: Locale = "en";

/**
 * False while parts of the app have German text only. Until then whoever has not chosen a language
 * gets German, and every other language is offered as incomplete.
 */
export const TRANSLATION_COMPLETE: boolean = false;

export const isLocale = (value: unknown): value is Locale =>
  LOCALES.some(({ code }) => code === value);
