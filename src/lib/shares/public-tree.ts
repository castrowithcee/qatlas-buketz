/** Trees of public pages. Without database access, so client components can use it too. */

export type InOrder<T> = T & {
  /** 0 for those at the top. */
  depth: number;
};

/** Each page followed by those below it, as one reads them. `pages` has every level in its order. */
export function inReadingOrder<
  T extends { id: string; parentId: string | null },
>(pages: T[]): InOrder<T>[] {
  const levels = Map.groupBy(pages, ({ parentId }) => parentId);
  const ordered: InOrder<T>[] = [];
  // Not recursive: nothing limits how deep pages are nested. The next one to read is the last.
  const waiting: InOrder<T>[] = [];
  const add = (parentId: string | null, depth: number) => {
    for (const page of levels.get(parentId)?.toReversed() ?? []) {
      waiting.push({ ...page, depth });
    }
  };
  add(null, 0);
  for (let page = waiting.pop(); page; page = waiting.pop()) {
    ordered.push(page);
    add(page.id, page.depth + 1);
  }
  return ordered;
}

/** What of a workspace is public right now, as far as the actor sees it. Never the links. */
export type PublicMarks = {
  /** Shared as a whole. */
  teamspaces: string[];
  /** Shared with everything below them. */
  pages: string[];
};

/** Why a page is public: by itself, through one above it or through its teamspace. */
export type PublicThrough =
  { kind: "page" | "above"; pageId: string } | { kind: "teamspace" };

/** Null for a page that is not public. `ancestorIds` starts at the top, as the way to a page does. */
export function publicThrough(
  marks: PublicMarks,
  page: { id: string; ancestorIds: string[]; placeId: string },
): PublicThrough | null {
  if (marks.pages.includes(page.id)) return { kind: "page", pageId: page.id };
  const above = page.ancestorIds.findLast((id) => marks.pages.includes(id));
  if (above) return { kind: "above", pageId: above };
  return marks.teamspaces.includes(page.placeId) ? { kind: "teamspace" } : null;
}
