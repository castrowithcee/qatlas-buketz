import type { Locale } from "./locales";

/** Dates, numbers and sorting by language, the same on the server and in the browser. */
const TAGS: Record<Locale, string> = { de: "de-DE", en: "en-US" };

export const formatTag = (locale: Locale) => TAGS[locale];

export const dateTimeFormat = (
  locale: Locale,
  options: Intl.DateTimeFormatOptions,
) => new Intl.DateTimeFormat(TAGS[locale], options);

export const numberFormat = (
  locale: Locale,
  options?: Intl.NumberFormatOptions,
) => new Intl.NumberFormat(TAGS[locale], options);

export const lowerCase = (locale: Locale) => (text: string) =>
  text.toLocaleLowerCase(TAGS[locale]);

export const collator = (locale: Locale, options?: Intl.CollatorOptions) =>
  new Intl.Collator(TAGS[locale], options);

/**
 * The first day of a week, 1 for Monday to 7 for Sunday. A language without a region stands for its
 * likely one in CLDR, de-DE and en-US. Fixed here: browsers differ in what they know of it.
 */
export const WEEK_START: Record<Locale, 1 | 7> = { de: 1, en: 7 };
