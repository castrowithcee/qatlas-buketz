/** Tables stay rectangular and have no joined cells, so these commands work on rows and columns as a grid. */

import type { Node } from "@tiptap/pm/model";
import {
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { isCell, type Place } from "./block-range";
import { breakHere, heldBy, rewrites, type Change } from "./change";

export type TablePlace = {
  table: Node;
  pos: number;
  row: number;
  column: number;
};

/** The table and cell the cursor is in. Null also where something stands in the table that is no cell. */
export function tableAt({ selection: { $from } }: Place): TablePlace | null {
  for (let depth = $from.depth; depth > 1; depth--) {
    if (!isCell($from.node(depth))) continue;
    const table = $from.node(depth - 2);
    const width = table.firstChild!.childCount;
    const isGrid = table.children.every(
      (row) =>
        row.type.name === "tableRow" &&
        row.childCount === width &&
        row.children.every(isCell),
    );
    if (!isGrid) return null;
    return {
      table,
      pos: $from.before(depth - 2),
      row: $from.index(depth - 2),
      column: $from.index(depth - 1),
    };
  }
  return null;
}

const isHead = ({ type }: Node) => type.name === "tableHeader";
export const hasHeaderRow = (table: Node) =>
  table.firstChild!.children.every(isHead);
export const hasHeaderColumn = (table: Node) =>
  table.childCount > 1 &&
  table.children.every(({ firstChild }) => isHead(firstChild!));

const cellAs = (cell: Node, head: boolean): Node =>
  isHead(cell) === head
    ? cell
    : cell.type.schema.nodes[head ? "tableHeader" : "tableCell"]!.create(
        cell.attrs,
        cell.content,
      );

/** The place before a child, or with an index behind the last one the end inside of the node. */
function placeBefore(parent: Node, pos: number, index: number) {
  let at = pos + 1;
  for (let it = 0; it < index; it++) at += parent.child(it).nodeSize;
  return at;
}

/** The place inside of a cell. */
export function cellStart(doc: Node, pos: number, row: number, column: number) {
  const table = doc.nodeAt(pos)!;
  const rowPos = placeBefore(table, pos, row);
  return placeBefore(table.child(row), rowPos, column) + 1;
}

export type Part = "row" | "column";

/** The first row or column that can change places: a header stays where it is. */
export const firstFree = (table: Node, part: Part) =>
  (part === "row" ? hasHeaderRow(table) : hasHeaderColumn(table)) ? 1 : 0;

export const countOf = (table: Node, part: Part) =>
  part === "row" ? table.childCount : table.firstChild!.childCount;

/**
 * Changes rows or columns and says where the cursor is afterwards. Every other cell stays the same one, and none turns
 * into a header or back: only then what somebody else writes there at the same time is kept.
 */
const changeLines =
  (
    change: (
      tr: Transaction,
      place: TablePlace,
    ) => { row: number; column: number } | null,
  ): Change =>
  (tr) => {
    const place = tableAt(tr);
    const cursor = place && change(tr, place);
    if (!cursor) return false;
    const at = cellStart(tr.doc, place.pos, cursor.row, cursor.column);
    tr.setSelection(TextSelection.create(tr.doc, at));
    return true;
  };

/** Changes each row at the place of one of its cells, from the last row so that the places before it stay right. */
function inEachRow(
  { table, pos }: TablePlace,
  column: number,
  change: (at: number, row: number) => void,
) {
  for (let row = table.childCount - 1; row >= 0; row--) {
    const rowPos = placeBefore(table, pos, row);
    change(placeBefore(table.child(row), rowPos, column), row);
  }
}

/** New rows look like the one beside them. */
function insertRows(
  tr: Transaction,
  { table, pos }: TablePlace,
  at: number,
  count: number,
  beside: number,
): boolean {
  if (at < firstFree(table, "row")) return false;
  const { tableRow, tableHeader, tableCell } = table.type.schema.nodes;
  const heads = firstFree(table, "column");
  const rows = Array.from({ length: count }, () =>
    tableRow!.create(
      null,
      table.child(beside).children.map(({ attrs }, column) =>
        (column < heads ? tableHeader! : tableCell!).create({
          align: attrs.align,
          colwidth: attrs.colwidth,
        }),
      ),
    ),
  );
  tr.insert(placeBefore(table, pos, at), rows);
  return true;
}

function insertColumns(
  tr: Transaction,
  place: TablePlace,
  at: number,
  count: number,
): boolean {
  const { table } = place;
  if (at < firstFree(table, "column")) return false;
  const { tableHeader, tableCell } = table.type.schema.nodes;
  const heads = firstFree(table, "row");
  inEachRow(place, at, (pos, row) => {
    const type = row < heads ? tableHeader! : tableCell!;
    tr.insert(
      pos,
      Array.from({ length: count }, () => type.create()),
    );
  });
  return true;
}

export const addRow = (side: -1 | 1): Change =>
  changeLines((tr, place) => {
    const { row, column } = place;
    const at = side < 0 ? row : row + 1;
    return insertRows(tr, place, at, 1, row) ? { row: at, column } : null;
  });

export const addColumn = (side: -1 | 1): Change =>
  changeLines((tr, place) => {
    const { row, column } = place;
    const at = side < 0 ? column : column + 1;
    return insertColumns(tr, place, at, 1) ? { row, column: at } : null;
  });

/** Adds rows or columns behind the last one. The cursor is in the first of them. */
export const appendLines = (part: Part, count: number): Change =>
  changeLines((tr, place) => {
    const at = countOf(place.table, part);
    if (part === "row") {
      insertRows(tr, place, at, count, at - 1);
      return { row: at, column: 0 };
    }
    insertColumns(tr, place, at, count);
    return { row: 0, column: at };
  });

export const deleteRow: Change = changeLines((tr, { table, pos, ...at }) => {
  if (table.childCount === 1) return null;
  const start = placeBefore(table, pos, at.row);
  tr.delete(start, start + table.child(at.row).nodeSize);
  return { row: Math.min(at.row, table.childCount - 2), column: at.column };
});

export const deleteColumn: Change = changeLines((tr, place) => {
  const { table, row, column } = place;
  const width = countOf(table, "column");
  if (width === 1) return null;
  inEachRow(place, column, (at, index) => {
    tr.delete(at, at + table.child(index).child(column).nodeSize);
  });
  return { row, column: Math.min(column, width - 2) };
});

const moveLine = (part: Part, target: (from: number) => number): Change =>
  changeLines((tr, { table, pos, row, column }) => {
    const from = part === "row" ? row : column;
    const to = target(from);
    const first = firstFree(table, part);
    const count = countOf(table, part);
    if (from < first || to < first || to >= count || to === from) return null;
    /** Runs for what holds the lines, from the last one so that the places before it stay right. */
    const inParents = (change: (parent: Node, at: number) => void) => {
      const now = tr.doc.nodeAt(pos)!;
      if (part === "row") return change(now, pos);
      for (let index = now.childCount - 1; index >= 0; index--) {
        change(now.child(index), placeBefore(now, pos, index));
      }
    };
    const taken: { from: number; to: number }[] = [];
    // Its copy comes first, and is a new node: otherwise it would be left to chance which of the two that change
    // places is written anew.
    inParents((parent, at) => {
      const { type, attrs, content, nodeSize } = parent.child(from);
      const start = placeBefore(parent, at, from);
      taken.push({ from: start, to: start + nodeSize });
      const copy = type.create(
        "id" in attrs ? { ...attrs, id: null } : attrs,
        content,
      );
      tr.insert(placeBefore(parent, at, to > from ? to + 1 : to), copy);
    });
    rewrites(tr, taken);
    if (count === 2) breakHere(tr);
    inParents((parent, at) => {
      const index = to < from ? from + 1 : from;
      const start = placeBefore(parent, at, index);
      tr.delete(start, start + parent.child(index).nodeSize);
    });
    if (part === "column") return { row, column: to };
    const at = placeBefore(tr.doc.nodeAt(pos)!, pos, to);
    tr.setNodeAttribute(at, "id", table.child(from).attrs.id);
    return { row: to, column };
  });

export const moveRow = (by: -1 | 1) => moveLine("row", (from) => from + by);
export const moveColumn = (by: -1 | 1) =>
  moveLine("column", (from) => from + by);
export const moveLineTo = (part: Part, to: number) => moveLine(part, () => to);

/** Says why the row or column with the cursor cannot be moved now: mostly because somebody writes in it. */
export function heldNotice(state: EditorState, part: Part): string | null {
  const move = part === "row" ? moveRow : moveColumn;
  const holder = heldBy(state, move(-1)) ?? heldBy(state, move(1));
  if (holder === "offline") {
    return "Ohne Verbindung lassen sich Zeilen und Spalten nicht verschieben.";
  }
  const line = part === "row" ? "Zeile" : "Spalte";
  return holder
    ? `${holder.name || "Jemand"} schreibt gerade in dieser ${line}.`
    : null;
}

/** Runs for each cell of the table, with its place. */
const changeCells =
  (
    change: (
      tr: Transaction,
      pos: number,
      cell: Node,
      row: number,
      column: number,
      place: TablePlace,
    ) => void,
  ): Change =>
  (tr) => {
    const place = tableAt(tr);
    if (!place) return false;
    let rowPos = place.pos + 1;
    place.table.children.forEach((row, rowIndex) => {
      let pos = rowPos + 1;
      row.children.forEach((cell, column) => {
        change(tr, pos, cell, rowIndex, column, place);
        pos += cell.nodeSize;
      });
      rowPos += row.nodeSize;
    });
    return true;
  };

const toggleHeader = (part: Part): Change =>
  changeCells((tr, pos, cell, row, column, { table }) => {
    if ((part === "row" ? row : column) !== 0) return;
    const inRow = hasHeaderRow(table) !== (part === "row");
    const inColumn = hasHeaderColumn(table) !== (part === "column");
    const head = (inRow && row === 0) || (inColumn && column === 0);
    const { type } = cellAs(cell, head);
    if (type !== cell.type) tr.setNodeMarkup(pos, type, cell.attrs);
  });
export const toggleHeaderRow = toggleHeader("row");
export const toggleHeaderColumn = toggleHeader("column");

export const alignColumn = (
  align: "left" | "center" | "right" | null,
): Change =>
  changeCells((tr, pos, _, __, column, place) => {
    if (column === place.column) tr.setNodeAttribute(pos, "align", align);
  });

/** In pixels, as far as there is room. */
export const setColumnWidth = (width: number | null): Change =>
  changeCells((tr, pos, _, __, column, place) => {
    if (column !== place.column) return;
    tr.setNodeAttribute(pos, "colwidth", width === null ? null : [width]);
  });

/** On to the next or previous cell. Behind the last one a new row begins. */
export const goToCell =
  (by: -1 | 1): Change =>
  (tr) => {
    const place = tableAt(tr);
    if (!place) return false;
    const { table, pos, row, column } = place;
    const width = table.firstChild!.childCount;
    const next = row * width + column + by;
    if (next < 0) return true;
    if (next >= width * table.childCount) {
      if (!addRow(1)(tr)) return false;
      const at = cellStart(tr.doc, pos, table.childCount, 0);
      tr.setSelection(TextSelection.create(tr.doc, at));
      return true;
    }
    const at = cellStart(tr.doc, pos, Math.floor(next / width), next % width);
    const end = at + tr.doc.resolve(at).parent.content.size;
    tr.setSelection(TextSelection.create(tr.doc, at, end));
    return true;
  };

/** Empties the cells of a selection that spans several. Without it their borders would be deleted, too. */
export const clearCells: Change = (tr) => {
  const { $from, $to, from, to } = tr.selection;
  if (!isCell($from.parent) || !isCell($to.parent)) return false;
  if ($from.sameParent($to) || $from.before(-2) !== $to.before(-2)) {
    return false;
  }
  const parts: [number, number][] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!isCell(node)) return;
    const start = pos + 1;
    const end = start + node.content.size;
    parts.push([Math.max(from, start), Math.min(to, end)]);
    return false;
  });
  for (const [start, end] of parts.reverse()) {
    if (end > start) tr.delete(start, end);
  }
  tr.setSelection(TextSelection.create(tr.doc, from));
  return true;
};
