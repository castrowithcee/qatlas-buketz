/**
 * The parts of a page that can be addressed: a section is a heading with what follows it among the same blocks up to
 * the next heading of the same or a higher level. All IDs are looked up in the one page that is given.
 */

import type { PageRange } from "./apply";
import { NODES } from "./schema";
import type { Page, UnknownNode } from "./types";
import { isPlaceholder } from "./write";

/** The name of the section in front of the first heading that is not inside of another block. */
export const START = "start";

/** Where content can be inserted: at either end of the page, otherwise behind the block with this ID. */
export type Position = "start" | "end" | (string & {});

const contentOf = (node: unknown) =>
  ((node as UnknownNode).content ?? []) as UnknownNode[];
const idOf = (node: UnknownNode) => node.attrs?.id as string | undefined;
const levelOf = (node: UnknownNode) => node.attrs!.level as number;

/** Every list of nodes in document order, nothing that Markdown only names. */
function* lists(
  node: UnknownNode,
  path: PageRange["path"] = [],
): Generator<{
  parent: UnknownNode;
  path: PageRange["path"];
  nodes: UnknownNode[];
}> {
  const nodes = contentOf(node);
  yield { parent: node, path, nodes };
  for (const [index, child] of nodes.entries()) {
    if (NODES.has(child.type) && !isPlaceholder(child)) {
      yield* lists(child, [...path, "content", index]);
    }
  }
}

/** Whether blocks of any kind stand in a node, unlike in a list, a table or columns. */
const holdsAnyBlock = ({ type }: UnknownNode) => {
  const content = NODES.get(type)?.content;
  return type === "doc" || content === "blocks" || content === "item";
};

export interface Section extends PageRange {
  /** The heading. */
  node: UnknownNode;
}

/** The sections of all headings, in the order of their headings. */
export function listSections(page: Page): Section[] {
  const result: (Section & { order: number })[] = [];
  const order = new Map<UnknownNode, number>();
  let count = 0;
  const number = (node: UnknownNode) => {
    order.set(node, count++);
    contentOf(node).forEach(number);
  };
  number(page as unknown as UnknownNode);

  for (const { path, nodes } of lists(page as unknown as UnknownNode)) {
    nodes.forEach((node, from) => {
      if (node.type !== "heading") return;
      let to = from + 1;
      while (
        to < nodes.length &&
        !(nodes[to]!.type === "heading" && levelOf(nodes[to]!) <= levelOf(node))
      ) {
        to++;
      }
      result.push({ node, path, from, to, order: order.get(node)! });
    });
  }
  return result
    .toSorted((a, b) => a.order - b.order)
    .map(({ node, path, from, to }) => ({ node, path, from, to }));
}

/** The blocks of a section, `null` if the page has no heading with this ID. */
export function findSection(page: Page, section: string): PageRange | null {
  if (section === START) {
    const nodes = contentOf(page);
    const first = nodes.findIndex(({ type }) => type === "heading");
    return { path: [], from: 0, to: first === -1 ? nodes.length : first };
  }
  const found = listSections(page).find(({ node }) => idOf(node) === section);
  return found ? { path: found.path, from: found.from, to: found.to } : null;
}

/**
 * The empty range to insert at. `anchor` is the block in front of it. `not_between_blocks` for a list item, a table
 * row or a column, behind which only another one of its kind can stand.
 */
export function findInsertion(
  page: Page,
  position: Position,
):
  | { range: PageRange; anchor?: UnknownNode }
  | "missing"
  | "not_between_blocks" {
  const at = (path: PageRange["path"], index: number) => ({
    path,
    from: index,
    to: index,
  });
  if (position === "start") return { range: at([], 0) };
  if (position === "end") return { range: at([], contentOf(page).length) };
  for (const { parent, path, nodes } of lists(page as unknown as UnknownNode)) {
    const index = nodes.findIndex((node) => idOf(node) === position);
    if (index === -1) continue;
    return holdsAnyBlock(parent)
      ? { range: at(path, index + 1), anchor: nodes[index]! }
      : "not_between_blocks";
  }
  return "missing";
}

/** The blocks of a range as a page of their own. */
export function pageOfRange(page: Page, { path, from, to }: PageRange): Page {
  const parent = path.reduce<unknown>(
    (node, key) => (node as Record<string | number, unknown>)[key],
    page,
  );
  const content = contentOf(parent).slice(from, to);
  return {
    formatVersion: page.formatVersion,
    type: "doc",
    ...(content.length > 0 && { content }),
  };
}
