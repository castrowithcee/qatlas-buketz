/** What can be done with a block as a whole. */

import { Fragment, type Node, type ResolvedPos } from "@tiptap/pm/model";
import {
  NodeSelection,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { NODES } from "@/lib/pages/format/schema";
import type { PaletteColor } from "@/lib/pages/format/types";
import { withNewIds } from "./block-ids";
import {
  blocksAround,
  blocksBetween,
  isItem,
  isList,
  isPlain,
  nodesOf,
  removeBlocks,
  selectedBlocks,
  type Blocks,
  type FindBlocks,
} from "./block-range";
import type { Change } from "./change";
import { emptyParagraph, itemFor } from "./convert";

/** The blocks as they may stand in this parent. Items take a list with them, or go into the one that is there. */
function fitInto(
  parent: Node,
  index: number,
  blocks: Node[],
  list: Node | null,
): Node[] | null {
  const now = !list
    ? blocks
    : isList(parent)
      ? blocks.map((it) => (isItem(it) ? itemFor(parent.type.name, it) : it))
      : [list.type.create(null, blocks)];
  return parent.canReplace(index, index, Fragment.from(now)) ? now : null;
}

const listAround = ({ parent }: Blocks) => (isList(parent) ? parent : null);

/** Moves blocks, with their IDs, to a place between two others. The selection goes with them. */
export function moveBlocks(
  tr: Transaction,
  blocks: Blocks,
  to: number,
): boolean {
  const { start, end } = blocks;
  if (to >= start && to <= end) return false;
  const $to = tr.doc.resolve(to);
  const now = fitInto(
    $to.parent,
    $to.index(),
    nodesOf(blocks),
    listAround(blocks),
  );
  if (!now) return false;
  const { selection } = tr;
  const inside =
    selection.from >= start && selection.to <= end ? selection : null;
  // Items that take their list with them stand one level deeper.
  const shift = now[0]!.nodeSize - nodesOf(blocks)[0]!.nodeSize > 0 ? 1 : 0;
  const size = Fragment.from(now).size;
  const steps = tr.steps.length;
  tr.insert(to, now);
  const from = to <= start ? start + size : start;
  removeBlocks(tr, blocksBetween(tr.doc, from, from + end - start));
  if (inside) {
    // What was behind the blocks and is still before them keeps its place.
    const at = to <= start ? to : tr.mapping.slice(steps + 1).map(to);
    const by = at + shift - start;
    tr.setSelection(
      inside instanceof NodeSelection
        ? NodeSelection.create(tr.doc, inside.from + by)
        : TextSelection.between(
            tr.doc.resolve(inside.anchor + by),
            tr.doc.resolve(inside.head + by),
          ),
    );
  }
  return true;
}

type Direction = -1 | 1;

/** The end that is next, inside of a block that others can be moved into. */
function edgeIn(block: Node, pos: number, by: Direction): number | null {
  const { name } = block.type;
  const isUp = by < 0;
  if (name === "blockquote" || name === "callout") {
    return isUp ? pos + block.nodeSize - 1 : pos + 1;
  }
  if (name !== "details" && name !== "columns") return null;
  const last = pos + block.nodeSize - 2;
  if (isUp || name === "details") {
    const part = block.lastChild!;
    if (NODES.get(part.type.name)?.content !== "blocks") return null;
    return isUp ? last : last - part.content.size;
  }
  return block.firstChild!.type.name === "column" ? pos + 2 : null;
}

/** The next place in this direction, as the page is read. Null at the edge of the page. */
function nextPlace(
  $pos: ResolvedPos,
  depth: number,
  by: Direction,
  areItems: boolean,
): number | null {
  const parent = $pos.node(depth);
  // On the way out the edge itself has no block on that side.
  const index = $pos.index(depth) + (by < 0 ? -1 : 0);
  const first = isItem(parent) ? 1 : 0;
  const next = index >= first ? parent.maybeChild(index) : null;
  const pos = $pos.pos;
  if (next) {
    const at = by < 0 ? pos - next.nodeSize : pos;
    if (areItems && isList(next)) {
      return by < 0 ? at + next.nodeSize - 1 : at + 1;
    }
    return edgeIn(next, at, by) ?? (by < 0 ? at : at + next.nodeSize);
  }
  if (depth === 0) return null;
  const outside = $pos.doc.resolve(
    by < 0 ? $pos.before(depth) : $pos.after(depth),
  );
  const around = depth - 1;
  switch (parent.type.name) {
    case "bulletList":
    case "orderedList":
    case "taskList":
      return nextPlace(outside, around, by, areItems);
    case "listItem":
    case "taskItem":
    case "column":
    case "detailsContent": {
      if (areItems && isItem(parent)) return outside.pos;
      const sibling = by < 0 ? outside.nodeBefore : outside.nodeAfter;
      const goesOn = parent.type.name !== "detailsContent" && sibling;
      if (goesOn && sibling.type === parent.type) {
        if (by < 0) return outside.pos - 1;
        const start = outside.pos + 1;
        // Behind the paragraph that an item begins with.
        return isItem(sibling) ? start + sibling.firstChild!.nodeSize : start;
      }
      return by < 0 ? outside.before(around) : outside.after(around);
    }
    default:
      return outside.pos;
  }
}

/** One place up or down, also into and out of the blocks around. */
export const moveBlock =
  (by: Direction, find: FindBlocks = selectedBlocks): Change =>
  (tr) => {
    const blocks = find(tr);
    if (!blocks) return false;
    const { parent, start, end, startIndex, endIndex, depth } = blocks;
    const areItems = isList(parent);
    const $edge = tr.doc.resolve(by < 0 ? start : end);
    // Inside of a list the next item is all there is to pass.
    const next = areItems
      ? parent.maybeChild(by < 0 ? startIndex - 1 : endIndex)
      : null;
    const to = next
      ? $edge.pos + by * next.nodeSize
      : nextPlace($edge, depth, by, areItems);
    return to !== null && moveBlocks(tr, blocks, to);
  };

export const duplicateBlock =
  (find: FindBlocks = selectedBlocks): Change =>
  (tr) => {
    const blocks = find(tr);
    if (!blocks) return false;
    const { end, start } = blocks;
    const { from, to } = tr.selection;
    tr.insert(end, withNewIds(Fragment.from(nodesOf(blocks))));
    if (from >= start && to <= end) {
      tr.setSelection(moved(tr, end - start));
    }
    return true;
  };

function moved({ selection, doc }: Transaction, by: number): Selection {
  return selection instanceof NodeSelection
    ? NodeSelection.create(doc, selection.from + by)
    : TextSelection.create(doc, selection.anchor + by, selection.head + by);
}

export const deleteBlock =
  (find: FindBlocks = selectedBlocks): Change =>
  (tr) => {
    const blocks = find(tr);
    if (!blocks) return false;
    removeBlocks(tr, blocks);
    const at = tr.mapping.map(blocks.start, -1);
    tr.setSelection(Selection.near(tr.doc.resolve(at)));
    return true;
  };

/** An empty paragraph, or in a list an empty item, to write in before or behind the blocks. */
export const addParagraph =
  (side: Direction, find: FindBlocks = selectedBlocks): Change =>
  (tr) => {
    const blocks = find(tr);
    if (!blocks) return false;
    const { parent, start, end } = blocks;
    const at = side < 0 ? start : end;
    const paragraph = emptyParagraph(tr.doc.type.schema);
    const item = isList(parent) && parent.children.find(isItem);
    tr.insert(at, item ? item.type.create(null, paragraph) : paragraph);
    tr.setSelection(TextSelection.create(tr.doc, at + (item ? 2 : 1)));
    return true;
  };

/** Goes on behind the block the cursor stands in, such as a table, a callout or code. */
export const leaveBlock: Change = (tr) => {
  let blocks = selectedBlocks(tr);
  while (blocks) {
    const around: Blocks | null = blocksAround(blocks);
    const [node] = nodesOf(blocks);
    if (!around || !(isPlain(node!) || isItem(node!))) break;
    blocks = around;
    if (!isItem(nodesOf(blocks)[0]!)) break;
  }
  if (!blocks) return false;
  const next = tr.doc.resolve(blocks.end).nodeAfter;
  if (next?.type.name === "paragraph" && next.childCount === 0) {
    tr.setSelection(TextSelection.create(tr.doc, blocks.end + 1));
    return true;
  }
  const found = blocks;
  return addParagraph(1, () => found)(tr);
};

/** Paragraphs and headings of the blocks, also those inside of other known blocks. */
function plainIn(doc: Node, { start, end }: Blocks): [Node, number][] {
  const found: [Node, number][] = [];
  doc.nodesBetween(start, end, (node, pos) => {
    if (pos >= start && isPlain(node)) found.push([node, pos]);
    return !node.isTextblock && !node.isAtom;
  });
  return found;
}

/** Colour, background and alignment of all text in the blocks. `null` is what a page has by itself. */
export const styleBlock =
  (
    name: "color" | "background" | "align",
    value: PaletteColor | "center" | "right" | null,
    find: FindBlocks = selectedBlocks,
  ): Change =>
  (tr) => {
    const blocks = find(tr);
    const found = blocks ? plainIn(tr.doc, blocks) : [];
    for (const [, pos] of found) tr.setNodeAttribute(pos, name, value);
    return found.length > 0;
  };

/** The value that all text in the blocks has, `undefined` without any or when they differ. */
export function styleOf(
  doc: Node,
  blocks: Blocks,
  name: "color" | "background" | "align",
): unknown {
  const values = new Set(plainIn(doc, blocks).map(([it]) => it.attrs[name]));
  return values.size === 1 ? [...values][0] : undefined;
}

export const setCallout =
  (
    attrs: { kind?: string; icon?: string | null; color?: string | null },
    find: FindBlocks,
  ): Change =>
  (tr) => {
    const blocks = find(tr);
    const node = blocks && nodesOf(blocks)[0];
    if (node?.type.name !== "callout") return false;
    // Another kind comes with its own colour.
    const isOtherKind = attrs.kind && attrs.kind !== node.attrs.kind;
    const next = isOtherKind ? { color: null, ...attrs } : attrs;
    for (const [name, value] of Object.entries(next)) {
      tr.setNodeAttribute(blocks!.start, name, value);
    }
    return true;
  };
