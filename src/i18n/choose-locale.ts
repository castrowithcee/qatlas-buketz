import { TRANSLATION_COMPLETE } from "./completeness";
import { isLocale, SOURCE_LOCALE, type Locale } from "./locales";

/** The supported language the browser asks for most, by its primary subtag. */
export function browserLocale(acceptLanguage: string | null): Locale | null {
  const wanted = (acceptLanguage ?? "")
    .split(",")
    .map((part) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.find((param) => param.trim().startsWith("q="));
      return {
        language: tag.trim().split("-")[0]!.toLowerCase(),
        weight: q ? Number(q.trim().slice(2)) : 1,
      };
    })
    .filter(({ weight }) => weight > 0)
    // Stable: equal weights keep the order of the browser.
    .sort((a, b) => b.weight - a.weight);
  return wanted.map(({ language }) => language).find(isLocale) ?? null;
}

/** The choice of the account, else of the browser, else the default of the instance. */
export function chooseLocale({
  account,
  acceptLanguage,
  instanceDefault,
  isComplete = TRANSLATION_COMPLETE,
}: {
  account: string | null;
  acceptLanguage: string | null;
  instanceDefault: Locale;
  isComplete?: boolean;
}): Locale {
  if (isLocale(account)) return account;
  if (!isComplete) return SOURCE_LOCALE;
  return browserLocale(acceptLanguage) ?? instanceDefault;
}
