"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { INCOMPLETE, PAGE_AT, refused, savePageValue } from "./page-value";
import type { SaveAnswer } from "./use-save";

const INPUT = z.object({
  ...PAGE_AT,
  labels: z.array(z.guid()),
  /** The labels that these replace. */
  base: z.array(z.guid()),
});

/** Gives a page exactly these labels. The ids are sorted in and out, so that equal sets are equal. */
export async function savePageLabelsAction(
  input: z.infer<typeof INPUT>,
): Promise<SaveAnswer<string[]>> {
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) return refused(INCOMPLETE);
  const { labels, base, ...at } = parsed.data;
  const answer = await savePageValue<string[]>(
    { ...at, value: labels.sort(), base: base.sort() },
    {
      valueOf: (page) =>
        page.labels
          .map((label) => (typeof label === "string" ? label : label.id))
          .sort(),
      changeOf: (labels) => ({ labels }),
      changed: () =>
        "Jemand hat inzwischen andere Etiketten gesetzt. Deine Auswahl ist noch nicht gespeichert.",
      invalid:
        "Ein gewähltes Etikett ist nicht mehr aktiv. Deine Auswahl ist nicht gespeichert.",
    },
  );
  // Brings the names of what is active now, and of what somebody else has set.
  if (answer.status === "refused") refresh();
  return answer;
}
