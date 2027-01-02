import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type { EmbedObject, ShownObject } from "@/lib/pages/embeddable";
import type { Drop, Offer, Point } from "../drag";
import { offerUndo } from "../undo";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "../page-locked";
import { checkEmbeddingAction, embedAction, takeBackAction } from "./actions";
import {
  offerOnOpenPage,
  openPage,
  type BlockPlace,
  type OpenPageTarget,
} from "./open-page";
import { isPageRow, reachNote, said, type DraggedObject } from "./words";

/** Showing something on a page, by dropping it there or from its menu. */

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

const KEPT =
  "Neben dem Verweis steht inzwischen mehr. Entferne ihn auf der Seite.";
const NOT_STORED =
  "Das Einfügen ist noch nicht gespeichert. Versuche es gleich noch einmal.";
const NO_PLACE =
  "Diese Stelle gibt es auf der Seite nicht mehr. Nichts wurde eingefügt.";

/**
 * Takes it back, in the editor where the page is open, otherwise at the server. `wasSaved`: whether the
 * server knows of it already.
 */
async function takeBack(
  pageId: string,
  object: EmbedObject,
  blocks: string[],
  words: { taken: string; gone: string },
  wasSaved: () => boolean = () => true,
): Promise<{ ok: boolean; message: string }> {
  const kept = { ok: false, message: KEPT };
  const here = openPage(pageId)?.takeBack(object, blocks);
  if (here === "taken") return { ok: true, message: words.taken };
  if (here === "kept") return kept;
  // Before the question: it may be stored while that is on its way.
  const isStored = wasSaved();
  const answer = await takeBackAction(pageId, object, blocks).catch(lost);
  switch (answer.status) {
    case "refused":
      return { ok: false, message: answer.message };
    case "kept":
      return kept;
    case "taken":
      return { ok: true, message: words.taken };
    case "gone":
      return isStored
        ? { ok: true, message: words.gone }
        : { ok: false, message: NOT_STORED };
  }
}

/** Puts it at the end of the page, and says so with the way back. Gives why it was refused. */
export async function embed(
  pageId: string,
  { kind, id }: ShownObject,
): Promise<string | undefined> {
  const object = { kind, id };
  const answer = await embedAction(pageId, object).catch(lost);
  if (answer.status === "refused") return answer.message;
  const { name, page, blocks, reach } = answer;
  offerUndo({
    text: `„${name}“ in „${page}“ eingebettet.${reachNote(kind, reach)}`,
    undo: () =>
      takeBack(pageId, object, blocks, {
        taken: `„${name}“ ist nicht mehr in „${page}“ eingebettet.`,
        gone: `„${name}“ stand schon nicht mehr in „${page}“.`,
      }),
  });
}

/** Puts it between two blocks of the open page. Gives why nothing was done. */
async function insert(
  target: OpenPageTarget,
  { kind, id }: EmbedObject,
  place: BlockPlace,
): Promise<string | undefined> {
  const { pageId, isSaved, lock } = target;
  if (lock) return lock === "locked" ? PAGE_LOCKED : PAGE_RESTRICTED;
  const object = { kind, id };
  // First: what the account does not see any more would end the connection of the editor.
  const ready = await checkEmbeddingAction(pageId, object).catch(lost);
  if (ready.status === "refused") return ready.message;
  const { name, contentType, reach } = ready;
  const blocks =
    openPage(pageId)?.insert({ ...object, contentType }, place) ?? "gone";
  if (blocks === "gone") return NO_PLACE;
  if (blocks === "refused") return;
  const words = said(kind, name);
  offerUndo({
    text: words.added + reachNote(kind, reach),
    undo: () => takeBack(pageId, object, blocks, words, isSaved),
  });
}

/** What dropping it there does: between the blocks of the open page, or on the row of a page. */
export function describeEmbed(
  drop: Pick<Drop, "zone">,
  object: DraggedObject,
  point: Point,
): Offer | string | null {
  const { zone } = drop;
  if (isPageRow(zone) && object.kind !== "page") {
    return `In „${zone!.name}“ einbetten`;
  }
  return offerOnOpenPage(drop, object, point);
}

/** Does it. There is no other place for a refusal than the message. */
export async function embedDropped(
  { zone, place }: Pick<Drop, "zone" | "place">,
  { kind, id }: EmbedObject,
): Promise<void> {
  if (!zone) return;
  const target = openPage(zone.id);
  const refusal = isPageRow(zone)
    ? kind !== "page" && (await embed(zone.id, { kind, id }))
    : target
      ? await insert(target, { kind, id }, place as BlockPlace)
      : NO_PLACE;
  if (refusal) offerUndo({ text: refusal, failed: true });
}
