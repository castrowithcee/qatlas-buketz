import type { EmbedKind, EmbedObject } from "@/lib/pages/embeddable";
import type { Lock } from "../lock-people";
import { dropZone, type Drop, type Offer, type Point } from "../drag";
import type { DraggedObject } from "./words";

/**
 * The page that is open for writing, as a target for what is dragged onto it. The editor puts itself
 * here, because the frame of the app imports nothing of it.
 */

/** Between two blocks, by their IDs: somebody else may write before the drop. */
export type BlockPlace = {
  block: string;
  side: "before" | "after";
  /** The one on the other side of the place. */
  other: string | null;
};

export type OpenPageTarget = {
  pageId: string;
  workspaceId: string;
  /** It takes nothing and says why. */
  lock: Lock | null;
  /** The place at a point of the window. Null where something of the kind cannot stand. */
  locate: (kind: EmbedKind, point: Point) => Omit<Offer, "label"> | null;
  /**
   * Puts it there and gives the IDs of what is new. `gone`: neither of the two blocks is there any more.
   * `refused`: the editor has said why.
   */
  insert: (
    object: EmbedObject & { contentType: string | null },
    place: BlockPlace,
  ) => string[] | "gone" | "refused";
  /** Takes it back in the editor, also what is not stored yet. `gone`: it is not there. */
  takeBack: (
    object: EmbedObject,
    blocks: string[],
  ) => "taken" | "gone" | "kept";
  /** Whether the service has confirmed everything, also once the page is closed. */
  isSaved: () => boolean;
};

const KIND = "open-page";
const open = new Map<string, OpenPageTarget>();

export const openPageZone = (pageId: string) =>
  dropZone({ kind: KIND, id: pageId, name: "" });

/** Returns how to end it. */
export function takeDrops(target: OpenPageTarget): () => void {
  open.set(target.pageId, target);
  return () => {
    if (open.get(target.pageId) === target) open.delete(target.pageId);
  };
}

export const openPage = (pageId: string) => open.get(pageId);

export const isOnOpenPage = ({ zone }: Pick<Drop, "zone">) =>
  zone?.kind === KIND;

/** What dropping it on the open page does. Null where that takes nothing. */
export function offerOnOpenPage(
  { zone }: Pick<Drop, "zone">,
  { kind, id, workspaceId }: DraggedObject,
  point: Point,
): Offer | string | null {
  const target = zone?.kind === KIND ? open.get(zone.id) : undefined;
  if (!target || target.workspaceId !== workspaceId) return null;
  if (kind === "page" && id === target.pageId) return null;
  if (target.lock) {
    return target.lock === "locked"
      ? "Diese Seite ist gesperrt"
      : "Diese Seite dürfen nur bestimmte Personen bearbeiten";
  }
  const found = target.locate(kind, point);
  return (
    found && {
      ...found,
      label: kind === "page" ? "Verweis hier einfügen" : "Hier einbetten",
    }
  );
}
