"use server";

import { z } from "zod";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { INCOMPLETE, PAGE_AT, refused, savePageValue } from "./page-value";
import type { SaveAnswer } from "./use-save";

const INPUT = z.object({
  ...PAGE_AT,
  title: z.string(),
  /** The title that this one replaces. */
  base: z.string(),
});

/** Stores a title written over the text of a page. */
export async function renamePageTitleAction(
  input: z.infer<typeof INPUT>,
): Promise<SaveAnswer<string>> {
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) return refused(INCOMPLETE);
  const { title, ...at } = parsed.data;
  return savePageValue<string>(
    { ...at, value: title },
    {
      valueOf: (page) => page.title,
      changeOf: (title) => ({ title }),
      changed: (current) =>
        `Die Seite heißt inzwischen „${current}“. Deine Eingabe ist noch nicht gespeichert.`,
      invalid: `Der Titel ist länger als ${PAGE_TITLE_MAX_LENGTH} Zeichen oder enthält Steuerzeichen.`,
    },
  );
}
