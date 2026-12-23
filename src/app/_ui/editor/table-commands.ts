/** Tables stay rectangular and have no joined cells, so these commands work on rows and columns as a grid. */

import type { Node } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { isCell, type Place } from "./block-range";
import type { Change } from "./change";

type TablePlace = {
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

type Grid = { row: Node | null; cells: Node[] }[];

const toGrid = (table: Node): Grid =>
  table.children.map((row) => ({ row, cells: [...row.children] }));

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

/** The place of a cell in the page. */
function cellStart(tr: Transaction, pos: number, row: number, column: number) {
  const table = tr.doc.nodeAt(pos)!;
  let at = pos + 1;
  for (let index = 0; index < row; index++) at += table.child(index).nodeSize;
  at++;
  for (let index = 0; index < column; index++) {
    at += table.child(row).child(index).nodeSize;
  }
  return at + 1;
}

/** Changes the grid and says in which cell the cursor is afterwards. Header cells stay in the first row and column. */
const changeGrid =
  (
    change: (
      grid: Grid,
      place: TablePlace,
    ) => { row: number; column: number } | null,
  ): Change =>
  (tr) => {
    const place = tableAt(tr);
    if (!place) return false;
    const { table, pos } = place;
    const row = hasHeaderRow(table);
    const column = hasHeaderColumn(table);
    const grid = toGrid(table);
    const cursor = change(grid, place);
    if (!cursor) return false;
    const { tableRow } = table.type.schema.nodes;
    const old = new Set(table.firstChild!.children);
    const oldFirst = new Set(table.children.map((it) => it.firstChild!));
    const rows = grid.map((line, rowIndex) => {
      const cells = line.cells.map((cell, columnIndex) => {
        const isFirst =
          (row && rowIndex === 0) || (column && columnIndex === 0);
        const wasFirst =
          (row && old.has(cell)) || (column && oldFirst.has(cell));
        // A header cell of its own somewhere in the table stays one.
        return isFirst || wasFirst ? cellAs(cell, isFirst) : cell;
      });
      const isSame =
        line.row?.childCount === cells.length &&
        cells.every((cell, index) => cell === line.row!.child(index));
      return isSame ? line.row! : tableRow!.create(line.row?.attrs, cells);
    });
    tr.replaceWith(
      pos,
      pos + table.nodeSize,
      table.type.create(table.attrs, rows),
    );
    const at = cellStart(tr, pos, cursor.row, cursor.column);
    tr.setSelection(TextSelection.create(tr.doc, at));
    return true;
  };

/** An empty cell that looks like the one beside it. */
const emptyLike = (cell: Node) =>
  cellAs(cell, false).type.schema.nodes.tableCell!.create({
    align: cell.attrs.align,
    colwidth: cell.attrs.colwidth,
  });

export const addRow = (side: -1 | 1): Change =>
  changeGrid((grid, { row, column }) => {
    const at = side < 0 ? row : row + 1;
    grid.splice(at, 0, { row: null, cells: grid[row]!.cells.map(emptyLike) });
    return { row: at, column };
  });

export const addColumn = (side: -1 | 1): Change =>
  changeGrid((grid, { row, column }) => {
    const at = side < 0 ? column : column + 1;
    for (const { cells } of grid) {
      cells.splice(at, 0, cells[column]!.type.schema.nodes.tableCell!.create());
    }
    return { row, column: at };
  });

export const deleteRow: Change = changeGrid((grid, { row, column }) => {
  if (grid.length === 1) return null;
  grid.splice(row, 1);
  return { row: Math.min(row, grid.length - 1), column };
});

export const deleteColumn: Change = changeGrid((grid, { row, column }) => {
  const width = grid[0]!.cells.length;
  if (width === 1) return null;
  for (const { cells } of grid) cells.splice(column, 1);
  return { row, column: Math.min(column, width - 2) };
});

export const moveRow = (by: -1 | 1): Change =>
  changeGrid((grid, { row, column }) => {
    if (!grid[row + by]) return null;
    grid.splice(row + by, 0, ...grid.splice(row, 1));
    return { row: row + by, column };
  });

export const moveColumn = (by: -1 | 1): Change =>
  changeGrid((grid, { row, column }) => {
    if (!grid[0]!.cells[column + by]) return null;
    for (const { cells } of grid) {
      cells.splice(column + by, 0, ...cells.splice(column, 1));
    }
    return { row, column: column + by };
  });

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

const toggleHeader = (part: "row" | "column"): Change =>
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
      const at = cellStart(tr, pos, table.childCount, 0);
      tr.setSelection(TextSelection.create(tr.doc, at));
      return true;
    }
    const at = cellStart(tr, pos, Math.floor(next / width), next % width);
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
