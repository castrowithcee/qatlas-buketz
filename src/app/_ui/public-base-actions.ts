"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { loadFields } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/data";
import { entryDisplay } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/view-options";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { nameBasePeople } from "@/lib/bases";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import { namedPeople } from "@/lib/bases/view-options";
import {
  endPublicBase,
  getPagePublicBases,
  previewPublicBase,
  publishBase,
  type PagePublicBase,
  type PublicBasePreview,
  type PublishBaseResult,
} from "@/lib/shares/public-bases";
import { filterText } from "./conditions";

// The bases that a public page shows, for those who manage the page or the base.

const GONE =
  "Das gibt es nicht mehr, oder du darfst es nicht mehr. Lade die Seite neu.";
const REFUSED: Record<
  Exclude<PublishBaseResult["status"], "published" | "changed">,
  string
> = {
  not_found:
    "Der Baustein oder der Link ist nicht mehr da. Hast du die Base gerade erst eingefügt, versuche es in einer Minute erneut.",
  forbidden: "Dafür musst du die Seite und die Base verwalten.",
  switched_off:
    "Der Owner hat öffentliche Freigaben für diesen Workspace abgeschaltet.",
  personal_area: "Eine Base aus einem persönlichen Bereich ist nie öffentlich.",
  no_table: "Diese Base hat noch keine Tabelle.",
  unavailable_view:
    "Du siehst die Ansicht dieses Bausteins nicht, oder es gibt sie nicht mehr. Wähle eine andere.",
  own_filter:
    "Ein Filter der Ansicht nennt „Ich“. Wer die öffentliche Seite liest, hat kein Konto. Entferne ihn vorher.",
  unavailable_filter:
    "Filter, Sortierung oder Gruppen der Ansicht nennen etwas, das es nicht mehr gibt. Ohne diesen Teil würden andere Einträge öffentlich als gedacht. Ändere die Ansicht vorher.",
  linked_filter:
    "Filter oder Sortierung der Ansicht nutzen eine Verknüpfung, Dateien oder eine Formel mit Verknüpfungen, Dateien oder Personen. Ändert sich dort etwas, würden andere Einträge öffentlich als gedacht. Ändere die Ansicht vorher.",
  unknown_presentation: "Diese Darstellung lässt sich nicht öffentlich zeigen.",
};

const currentActor = async () => getSessionActor(await headers());

/** Null when the account does not see the page. */
export async function loadPageBasesAction(
  pageId: string,
): Promise<PagePublicBase[] | null> {
  const actor = await currentActor();
  const asked = z.guid().safeParse(pageId);
  return actor && asked.success ? getPagePublicBases(actor, asked.data) : null;
}

const id = z.guid().toLowerCase();
const TARGET = z.object({
  pageId: id,
  shareId: id,
  baseId: id,
  viewId: id.nullable(),
});
type Target = z.infer<typeof TARGET>;

/** With the filter in words, empty without any. */
export type ShownPreview = Omit<PublicBasePreview, "filter" | "tableId"> & {
  filter: string;
};
export type PublicBaseAnswer =
  | { status: "preview"; preview: ShownPreview; note?: string }
  | { status: "done" }
  | { status: "refused"; message: string };
const refused = (message: string): PublicBaseAnswer => ({
  status: "refused",
  message,
});

export async function previewPublicBaseAction(
  target: Target,
): Promise<PublicBaseAnswer> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const asked = TARGET.safeParse(target);
  if (!asked.success) return refused(GONE);
  const found = await previewPublicBase(actor, asked.data);
  if (found.status !== "ok") return refused(REFUSED[found.status]);
  const { tableId, filter, ...preview } = found;
  const words = await filterWords(actor, asked.data.baseId, tableId, filter);
  // Without the words nobody could tell what is agreed to.
  return words === null
    ? refused(GONE)
    : { status: "preview", preview: { ...preview, filter: words } };
}

async function filterWords(
  actor: Actor,
  baseId: string,
  tableId: string,
  filter: BaseFilter,
): Promise<string | null> {
  if (filter.conditions.length === 0) return "";
  const fields = await loadFields(actor, baseId, tableId);
  if (!fields) return null;
  const named = namedPeople(filter, fields).map(({ accountId }) => accountId);
  const people = await nameBasePeople(actor, baseId, named);
  return filterText(entryDisplay(fields, people, baseId).conditions!, filter);
}

/** `seen` is that of the preview. Where it is another one by now, the answer is the new preview. */
export async function publishBaseAction(
  target: Target,
  seen: string,
): Promise<PublicBaseAnswer> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const asked = TARGET.safeParse(target);
  if (!asked.success) return refused(GONE);
  const { status } = await publishBase(actor, asked.data, String(seen));
  if (status === "changed") {
    const now = await previewPublicBaseAction(asked.data);
    return now.status === "preview"
      ? {
          ...now,
          note: "Es hat sich inzwischen etwas geändert. Prüfe erneut, was öffentlich wird.",
        }
      : now;
  }
  if (status !== "published") return refused(REFUSED[status]);
  // The globe at the base follows.
  refresh();
  return { status: "done" };
}

export async function endPublicBaseAction(
  grantId: string,
): Promise<PublicBaseAnswer> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  await endPublicBase(actor, String(grantId));
  refresh();
  // One that is gone already is what was asked for.
  return { status: "done" };
}
