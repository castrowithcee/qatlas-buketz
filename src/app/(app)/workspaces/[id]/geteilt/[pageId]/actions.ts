"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { changeSharedPage, getSharedPage } from "@/lib/shares";

const INPUT = z.object({
  pageId: z.guid(),
  version: z.int().positive(),
  title: z.string(),
});

export type SharedRenameAnswer = { message: string } & (
  { status: "done" } | { status: "refused"; now?: { version: number } }
);

const refused = (message: string, version?: number): SharedRenameAnswer => ({
  status: "refused",
  message,
  ...(version !== undefined && { now: { version } }),
});
const GONE =
  "Diese Seite gibt es nicht mehr, oder du darfst sie nicht mehr sehen.";

/** Gives a page another title that is shared with the account to edit. */
export async function renameSharedPageAction(
  input: z.infer<typeof INPUT>,
): Promise<SharedRenameAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) {
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  const { pageId, ...change } = parsed.data;
  const result = await changeSharedPage(actor, pageId, change);
  switch (result.status) {
    case "changed":
      refresh();
      return {
        status: "done",
        message: `Seite in „${result.page.title}“ umbenannt.`,
      };
    case "invalid":
      return refused(
        `Der Titel fehlt oder ist länger als ${PAGE_TITLE_MAX_LENGTH} Zeichen.`,
      );
    case "version_conflict": {
      const now = await getSharedPage(actor, pageId);
      return now
        ? refused(
            `Die Seite heißt inzwischen „${now.title}“. Deine Eingabe ist noch nicht gespeichert. Speichere erneut, um sie zu übernehmen.`,
            now.version,
          )
        : refused(GONE);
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
