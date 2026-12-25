"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  endPublicBase,
  getPagePublicBases,
  previewPublicBase,
  publishBase,
  type PagePublicBase,
  type PublicBasePreview,
  type PublishBaseResult,
} from "@/lib/shares/public-bases";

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
    "Filter oder Sortierung nutzen ein Feld, das nicht verfügbar ist. Ändere die Ansicht vorher.",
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

export type PublicBaseAnswer =
  | { status: "preview"; preview: PublicBasePreview; note?: string }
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
  const { status, ...preview } = await previewPublicBase(actor, asked.data);
  return status === "ok"
    ? { status: "preview", preview: preview as PublicBasePreview }
    : refused(REFUSED[status]);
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
