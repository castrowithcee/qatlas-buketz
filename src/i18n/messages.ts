import { FALLBACK_LOCALE, type Locale } from "./locales";

/** The areas of text, one file each. A page hands the browser only those it shows. */
export const MESSAGE_AREAS = ["frame", "appearance", "connections"] as const;
export type MessageArea = (typeof MESSAGE_AREAS)[number];

export type Messages = { [key: string]: string | Messages };

/** `own` over `fallback`, so that a text which is missing stands there in the other language. */
export function withFallback(fallback: Messages, own: Messages): Messages {
  const merged: Messages = { ...fallback };
  for (const [key, value] of Object.entries(own)) {
    const other = merged[key];
    merged[key] =
      typeof value === "object" && typeof other === "object"
        ? withFallback(other, value)
        : value;
  }
  return merged;
}

async function readArea(locale: Locale, area: MessageArea): Promise<Messages> {
  try {
    return (await import(`./messages/${locale}/${area}.json`)).default;
  } catch {
    // A language may lack a whole file.
    return {};
  }
}

export async function loadMessages(
  locale: Locale,
  areas: readonly MessageArea[] = MESSAGE_AREAS,
): Promise<Messages> {
  const entries = await Promise.all(
    areas.map(
      async (area) =>
        [
          area,
          withFallback(
            await readArea(FALLBACK_LOCALE, area),
            await readArea(locale, area),
          ),
        ] as const,
    ),
  );
  return Object.fromEntries(entries);
}
