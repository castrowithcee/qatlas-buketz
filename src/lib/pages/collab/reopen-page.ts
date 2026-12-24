/** The way back from what whoever has a share was given of a page, see `closePage`. */

import { isDeepStrictEqual } from "node:util";
import { sortedJson } from "../format/canonical";
import type { Page, UnknownNode } from "../format/types";

const childrenOf = (node: UnknownNode) => (node.content ?? []) as UnknownNode[];
const idOf = (node: UnknownNode) => node.attrs?.id as string | undefined;

/** The blocks of the page by their ID, in document order. */
function blocksOf(content: unknown): Map<string, UnknownNode> {
  const blocks = new Map<string, UnknownNode>();
  const stack = ((content ?? []) as UnknownNode[]).toReversed();
  while (stack.length > 0) {
    const node = stack.pop()!;
    const id = idOf(node);
    if (id !== undefined) blocks.set(id, node);
    stack.push(...childrenOf(node).toReversed());
  }
  return blocks;
}

/** The block with only the IDs of the blocks inside of it. */
const ownPart = (node: UnknownNode): unknown => ({
  ...node,
  content: childrenOf(node).map((child) => idOf(child) ?? ownPart(child)),
});

/**
 * `next` is what became of `closed`, which was made of `stored`. Every block that is the same as
 * before comes back as it is stored. `hidden` has the IDs of the others that lose something of their
 * own that was not shown, with whether they are gone altogether.
 */
export function reopenPage(
  stored: Page,
  closed: Page,
  next: Page,
): { page: Page; hidden: { id: string; isGone: boolean }[] } {
  const storedBlocks = blocksOf(stored.content);
  const closedBlocks = blocksOf(closed.content);
  const same = new Set<string>();
  const reopen = (node: UnknownNode): UnknownNode => {
    const id = idOf(node);
    const before = id === undefined ? undefined : closedBlocks.get(id);
    if (before && isDeepStrictEqual(node, before)) {
      for (const inside of blocksOf([before]).keys()) same.add(inside);
      return storedBlocks.get(id!)!;
    }
    return node.content
      ? { ...node, content: childrenOf(node).map(reopen) }
      : node;
  };
  const content = childrenOf(next as unknown as UnknownNode).map(reopen);
  const left = blocksOf(next.content);
  const hidden = [...closedBlocks].flatMap(([id, node]) =>
    same.has(id) ||
    sortedJson(ownPart(node)) === sortedJson(ownPart(storedBlocks.get(id)!))
      ? []
      : [{ id, isGone: !left.has(id) }],
  );
  return {
    page: { ...next, ...(next.content && { content }) } as unknown as Page,
    hidden,
  };
}
