import { isLocale, LOCALES, SOURCE_LOCALE, type Locale } from "./locales";

/** The language of the instance for whoever states none. */
export function readDefaultLocale(
  env: Record<string, string | undefined> = process.env,
): Locale {
  const value = env.QONE_DEFAULT_LANGUAGE;
  if (!value) return SOURCE_LOCALE;
  if (!isLocale(value)) {
    throw new Error(
      `Environment variable QONE_DEFAULT_LANGUAGE must be one of ${LOCALES.map(({ code }) => code).join(", ")}`,
    );
  }
  return value;
}
