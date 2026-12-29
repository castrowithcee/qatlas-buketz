"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import { changePage, getPageView } from "@/lib/pages";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import type { SaveAnswer } from "./use-save";

const INPUT = z.object({
  place: z.object({
    kind: z.enum(["project", "teamspace", "personal"]),
    id: z.guid(),
  }),
  pageId: z.guid(),
  title: z.string(),
  /** The title that this one replaces. */
  base: z.string(),
});

const refused = (message: string, current?: string): SaveAnswer<string> => ({
  status: "refused",
  message,
  ...(current !== undefined && { current }),
});
const GONE =
  "Diese Seite gibt es nicht mehr, oder du darfst sie nicht mehr sehen.";

/**
 * Stores a title written over the text of a page. A change of somebody else to the title stands
 * against it; other changes of the page do not.
 */
export async function renamePageTitleAction(
  input: z.infer<typeof INPUT>,
): Promise<SaveAnswer<string>> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) {
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  const { place, pageId, title, base } = parsed.data;
  const now = await getPageView(actor, place, pageId);
  if (!now) return refused(GONE);
  const changedMeanwhile = (current: string) =>
    refused(
      `Die Seite heißt inzwischen „${current}“. Deine Eingabe ist noch nicht gespeichert.`,
      current,
    );
  if (now.title !== base && now.title !== title)
    return changedMeanwhile(now.title);
  const result = await changePage(actor, pageId, {
    version: now.version,
    title,
  });
  switch (result.status) {
    case "changed":
      refresh();
      return {
        status: "saved",
        value: result.page.title,
        version: result.page.version,
      };
    case "invalid":
      return refused(
        `Der Titel ist länger als ${PAGE_TITLE_MAX_LENGTH} Zeichen oder enthält Steuerzeichen.`,
      );
    case "version_conflict": {
      const then = await getPageView(actor, place, pageId);
      if (!then) return refused(GONE);
      return then.title === base
        ? refused("Die Seite wurde inzwischen geändert. Sende erneut.")
        : changedMeanwhile(then.title);
    }
    case "restricted":
      return refused(
        "Diese Seite dürfen nur bestimmte Personen bearbeiten. Nichts wurde geändert.",
      );
    case "locked":
      return refused("Diese Seite ist gesperrt. Nichts wurde geändert.");
    case "forbidden":
      return refused("Du darfst diese Seite nur noch lesen.");
    default:
      return refused(GONE);
  }
}
