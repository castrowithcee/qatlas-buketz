import { keyOf, listTargets, type Target } from "./collab/targets";
import { createBlockId } from "./format/ids";
import type { Page, UnknownNode } from "./format/types";

/** Puts a block at the end of a page and takes it off again, on the page as JSON. */

const contentOf = (node: { content?: unknown }) =>
  (node.content ?? []) as UnknownNode[];
/** Without the key when nothing is left, as a stored page has it. */
const withContent = (page: Page, content: UnknownNode[]) =>
  ({
    ...page,
    content: content.length > 0 ? content : undefined,
  }) as Page;
const emptyParagraph = () => ({
  type: "paragraph",
  attrs: { id: createBlockId() },
});
const isEmptyParagraph = (node: UnknownNode | undefined) =>
  node?.type === "paragraph" && contentOf(node).length === 0;

/**
 * As the editor does it: an empty paragraph at the end stays there as the place to write on, and where
 * there is none it gets one. `blocks` are the IDs of what is new, the block itself first.
 */
export function putAtEnd(
  page: Page,
  block: UnknownNode,
): { page: Page; blocks: string[] } {
  const id = createBlockId();
  const added = { ...block, attrs: { ...block.attrs, id } };
  const content = contentOf(page);
  const last = content.at(-1);
  if (last && isEmptyParagraph(last)) {
    const next = [...content.slice(0, -1), added, last];
    return { page: withContent(page, next), blocks: [id] };
  }
  const end = emptyParagraph();
  const next = [...content, added, end];
  return { page: withContent(page, next), blocks: [id, end.attrs.id] };
}

/**
 * Without what putAtEnd added, wherever others have moved it. Null when the block is gone or stands for
 * something else by now. The paragraph behind it only goes while it is the empty end of the page.
 */
export function takeOut(
  page: Page,
  [id, end]: string[],
  target: Target,
): Page | null {
  let isFound = false;
  const without = (nodes: UnknownNode[]): UnknownNode[] =>
    nodes.flatMap((node) => {
      if (isFound) return [node];
      if (node.attrs?.id === id) {
        const targets = listTargets([node]);
        isFound =
          contentOf(node).length === 0 &&
          targets.some((it) => keyOf(it) === keyOf(target));
        return isFound ? [] : [node];
      }
      const rest = without(contentOf(node));
      if (!isFound) return [node];
      // A column or a note needs something in it.
      return [
        { ...node, content: rest.length > 0 ? rest : [emptyParagraph()] },
      ];
    });
  const content = without(contentOf(page));
  if (!isFound) return null;
  const last = content.at(-1);
  if (end !== undefined && last?.attrs?.id === end && isEmptyParagraph(last)) {
    content.pop();
  }
  return withContent(page, content);
}
