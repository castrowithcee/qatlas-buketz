/** What a reconciliation makes of a page or file and its comparison. Without database access. */

import type { ReconciledOutcome } from "../rules";
import type { ComparedItem } from "./comparison";

export type ReconciledPageOutcome = ReconciledOutcome;

/** Links without a target do not count: they are told beside it. */
export function reconcilePage({
  objectId,
  current,
  changes,
}: Pick<
  ComparedItem,
  "objectId" | "current" | "changes"
>): ReconciledPageOutcome {
  if (objectId === null) return "missing";
  if (!current) return "trashed";
  return changes.length > 0 ? "different" : "complete";
}

type Both = { source: number; buketz: number };
type Objects = Both & { different: number; missing: number; trashed: number };
/** In Buketz only what the actor sees, and nothing in the trash. */
export type PageReconciliation = {
  pages: Objects;
  /** With the Markdown files, if they are kept. */
  files: Objects;
  /** Pages that lie below another one of the source. */
  subpages: Both;
  /** Links to pages, files and issues. */
  links: Both;
  /** From earlier imports of the source, which does not hold them any more. */
  absent: { pages: number; files: number; trashed: number };
};

const noObjects = (): Objects => ({
  source: 0,
  buketz: 0,
  different: 0,
  missing: 0,
  trashed: 0,
});
export const nothingCounted = (): PageReconciliation => ({
  pages: noObjects(),
  files: noObjects(),
  subpages: { source: 0, buketz: 0 },
  links: { source: 0, buketz: 0 },
  absent: { pages: 0, files: 0, trashed: 0 },
});

export function countPage(
  total: PageReconciliation,
  item: Pick<
    ComparedItem,
    "kind" | "objectId" | "current" | "changes" | "isSubpage" | "links"
  >,
): void {
  const outcome = reconcilePage(item);
  const objects = total[item.kind === "page" ? "pages" : "files"];
  objects.source++;
  if (item.current) objects.buketz++;
  if (outcome !== "complete") objects[outcome]++;
  if (item.isSubpage) {
    total.subpages.source++;
    const isPlaced = !item.changes.some(({ field }) => field === "parent");
    if (item.current && isPlaced) total.subpages.buketz++;
  }
  total.links.source += item.links.source;
  total.links.buketz += item.links.buketz;
}
