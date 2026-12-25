import {
  firstFree,
  layDown,
  MAX_BLOCKS,
  type AppBlock,
  type AppDocument,
  type AppPage,
  type Rect,
} from "@/lib/apps/format";

/**
 * Changes of the document of an app, each as a new one. What stays keeps its objects, and a change that has no effect
 * or no room gives the same document back.
 */

export function changePage(
  document: AppDocument,
  pageId: string,
  change: (page: AppPage) => AppPage,
): AppDocument {
  const page = document.pages.find(({ id }) => id === pageId);
  const next = page && change(page);
  if (!page || next === page) return document;
  return {
    ...document,
    pages: document.pages.map((one) => (one === page ? next! : one)),
  };
}

const withBlocks = (page: AppPage, blocks: AppBlock[] | null): AppPage =>
  blocks && blocks.some((block, at) => block !== page.blocks[at])
    ? { ...page, blocks }
    : page;

/** At the place that is wanted, else at the first free one. */
export const addBlock = (
  document: AppDocument,
  pageId: string,
  block: AppBlock,
  at?: Pick<Rect, "x" | "y">,
) =>
  changePage(document, pageId, (page) => {
    const place = at ?? firstFree(page.blocks, block);
    return place && page.blocks.length < MAX_BLOCKS
      ? withBlocks(
          page,
          // The place may be a whole block with an id of its own.
          layDown(page.blocks, { ...block, x: place.x, y: place.y }),
        )
      : page;
  });

export const placeBlock = (
  document: AppDocument,
  pageId: string,
  blockId: string,
  { x, y, w, h }: Rect,
) =>
  changePage(document, pageId, (page) => {
    const block = page.blocks.find(({ id }) => id === blockId);
    if (!block) return page;
    const isThere =
      block.x === x && block.y === y && block.w === w && block.h === h;
    return isThere
      ? page
      : withBlocks(page, layDown(page.blocks, { ...block, x, y, w, h }));
  });

export const removeBlock = (
  document: AppDocument,
  pageId: string,
  blockId: string,
) =>
  changePage(document, pageId, (page) => {
    const blocks = page.blocks.filter(({ id }) => id !== blockId);
    return blocks.length < page.blocks.length ? { ...page, blocks } : page;
  });
