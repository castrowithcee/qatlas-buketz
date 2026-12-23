/** Builds the new state from what was matched. What stayed equal is the stored block itself. */

import { assignBlockIds, createBlockId } from "./ids";
import type { Matcher } from "./match";
import { describeCell, withBlocks, type Item } from "./match-tree";
import { describeTable, readTableAttributes } from "./table";
import { PLACEHOLDER, type TableCell, type UnknownNode } from "./types";

/** `used` has every ID of the page and gets the new ones. */
export function rebuild(
  draft: Item,
  matches: Matcher,
  used: Set<string>,
): UnknownNode[] {
  const build = (d: Item, node = d.node): UnknownNode => {
    const b = matches.before.get(d);
    const source = matches.copies.get(d);
    if (source) return copyOf(source);
    if (b && (d.type === PLACEHOLDER || matches.verbatim.has(d))) return b.node;
    if (b?.type === "tableRow" && d.type === "tableRow") {
      return mergeRow(b.node, node);
    }

    const rows = b?.type === "table" && d.type === "table" && keepCells(b, d);
    const blocks = d.children.map((child, index) =>
      build(child, rows ? rows[index] : undefined),
    );
    if (b?.own !== d.own) {
      return withBlocks(withId(node, b?.id ?? createId(used)), blocks);
    }
    const isUnchanged =
      blocks.length === b.children.length &&
      blocks.every((block, index) => block === b.children[index]!.node);
    return isUnchanged ? b.node : withBlocks(b.node, blocks);
  };

  /**
   * `cells` names single cells by their place. Where a row was added or removed and `cells` was left as it was, it is
   * still about the rows it was written for.
   */
  const keepCells = (b: Item, d: Item): UnknownNode[] | null => {
    const was = describeTable(b.children.map(cellsOf));
    const is = describeTable(d.children.map(cellsOf));
    if (!was.attributes.cells || JSON.stringify(was) !== JSON.stringify(is)) {
      return null;
    }
    const size = { rows: d.children.length, columns: is.aligns.length };
    const plain = { ...is.attributes, cells: undefined };
    const { form } = readTableAttributes(plain, is.aligns, size);
    const kept = new Set(d.children.map((row) => matches.before.get(row)));
    return d.children.map((row, index) => {
      const before = matches.before.get(row);
      const replaced = b.children[index];
      if (!before && replaced && !kept.has(replaced)) return row.node;
      const isSamePlace =
        before?.parent === b && (before.index === 0) === (index === 0);
      if (before && !isSamePlace) return row.node;
      const own = before && cellsOf(before);
      const content = cellsOf(row).map(({ content }, column) => {
        const { type, attrs } = own?.[column] ?? form(index, column);
        return { type, ...(attrs && { attrs }), ...(content && { content }) };
      });
      return { ...row.node, content };
    });
  };
  return draft.children.map((d) => build(d));
}

const cellsOf = ({ node }: Item) => (node.content ?? []) as TableCell[];

function mergeRow(before: UnknownNode, row: UnknownNode): UnknownNode {
  const cells = (before.content ?? []) as UnknownNode[];
  const known = new Map(cells.map((cell) => [describeCell(cell), cell]));
  const content = ((row.content ?? []) as UnknownNode[]).map(
    (cell) => known.get(describeCell(cell)) ?? cell,
  );
  const isUnchanged =
    content.length === cells.length &&
    content.every((cell, i) => describeCell(cell) === describeCell(cells[i]!));
  return isUnchanged ? before : { ...before, content };
}

const withId = (node: UnknownNode, id: string): UnknownNode => ({
  ...node,
  attrs: { ...node.attrs, id },
});

function createId(used: Set<string>): string {
  let id = createBlockId();
  while (used.has(id)) id = createBlockId();
  used.add(id);
  return id;
}

/** The same content, with a new ID for every block that has one. */
function copyOf(node: UnknownNode): UnknownNode {
  // Every ID of the second one is a repeated one.
  const page = { type: "doc", content: [node, node] };
  return assignBlockIds(page).content[1]!;
}
