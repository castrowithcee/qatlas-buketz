/**
 * What a table of GFM cannot say, as attributes of `:::table`. Without them the first row is the header, no column
 * has a width, and all cells of a column are aligned like its first one.
 *
 * - `header`: `none`, `column` for the first column, `both` for first row and first column.
 * - `widths`: one entry for each column, `auto` where there is none, such as `120,auto`.
 * - `cells`: single cells that differ, such as `B2:align=right A3:width=80 C1:header=no`.
 */

import type { TableCell } from "./types";

export interface TableAttributes {
  header?: string;
  widths?: string;
  cells?: string;
}
type Align = "left" | "center" | "right";
interface CellForm {
  header: boolean;
  align?: Align;
  width?: number;
}

const isHeader = (pattern: string, row: number, column: number) =>
  ((pattern === "row" || pattern === "both") && row === 0) ||
  ((pattern === "column" || pattern === "both") && column === 0);

/** A name as in a spreadsheet: `A1` is the first cell of the first row. */
function cellName(row: number, column: number): string {
  let name = "";
  for (let rest = column + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return `${name}${row + 1}`;
}

function isInside(
  name: string,
  { rows, columns }: { rows: number; columns: number },
): boolean {
  const letters = name.replace(/\d+$/, "");
  let column = 0;
  for (const letter of letters) column = column * 26 + codeOfLetter(letter);
  return column <= columns && Number(name.slice(letters.length)) <= rows;
}
const codeOfLetter = (letter: string) => letter.charCodeAt(0) - 64;

/** Alignment of each column for the delimiter row, and the attributes for everything else. */
export function describeTable(rows: TableCell[][]): {
  aligns: (Align | undefined)[];
  attributes: TableAttributes;
} {
  const forms = rows.map((cells) =>
    cells.map(({ type, attrs }): CellForm => ({
      header: type === "tableHeader",
      align: attrs?.align,
      width: attrs?.colwidth?.[0],
    })),
  );
  const first = forms[0]!;
  const row = first.every((cell) => cell.header);
  const column = forms.length > 1 && forms.every((cells) => cells[0]!.header);
  const header = row ? (column ? "both" : "row") : column ? "column" : "none";
  const cells: string[] = [];
  forms.forEach((form, rowIndex) =>
    form.forEach((cell, columnIndex) => {
      const name = cellName(rowIndex, columnIndex);
      const base = first[columnIndex]!;
      if (cell.header !== isHeader(header, rowIndex, columnIndex)) {
        cells.push(`${name}:header=${cell.header ? "yes" : "no"}`);
      }
      if (cell.align !== base.align) {
        cells.push(`${name}:align=${cell.align ?? "none"}`);
      }
      if (cell.width !== base.width) {
        cells.push(`${name}:width=${cell.width ?? "auto"}`);
      }
    }),
  );
  return {
    aligns: first.map(({ align }) => align),
    attributes: {
      header: header === "row" ? undefined : header,
      widths: first.some(({ width }) => width)
        ? first.map(({ width }) => width ?? "auto").join()
        : undefined,
      cells: cells.length > 0 ? cells.join(" ") : undefined,
    },
  };
}

/** The type and attributes of a cell by its place. `rejected` names the attributes with parts that have no effect. */
export function readTableAttributes(
  { header = "row", widths, cells }: TableAttributes,
  aligns: (Align | null | undefined)[],
  size: { rows: number; columns: number },
): {
  form: (row: number, column: number) => Omit<TableCell, "content">;
  rejected: (keyof TableAttributes)[];
} {
  const rejected = new Set<keyof TableAttributes>();
  if (!["row", "none", "column", "both"].includes(header)) {
    rejected.add("header");
    header = "row";
  }
  const toWidth = (value: string) =>
    /^[1-9]\d{0,3}$|^10000$/.test(value) ? Number(value) : undefined;
  const columns = (widths ?? "auto").split(",").map((entry) => {
    const value = entry.trim();
    if (!toWidth(value) && value !== "auto") rejected.add("widths");
    return toWidth(value);
  });
  if (columns.length > size.columns) rejected.add("widths");

  const single = new Map<string, Partial<Record<string, string>>>();
  const entries = cells?.split(/\s+/).filter(Boolean);
  if (entries?.length === 0) rejected.add("cells");
  for (const entry of entries ?? []) {
    const [, name, key, value] =
      /^([A-Z]{1,4}[1-9]\d{0,6}):(?:(align)=(left|center|right|none)|(width)=(\w+)|(header)=(yes|no))$/
        .exec(entry)
        ?.filter((part) => part !== undefined) ?? [];
    const own = name === undefined ? undefined : (single.get(name) ?? {});
    if (
      !own ||
      !isInside(name!, size) ||
      (key === "width" && value !== "auto" && !toWidth(value!)) ||
      Object.hasOwn(own, key!)
    ) {
      rejected.add("cells");
    } else {
      own[key!] = value;
      single.set(name!, own);
    }
  }
  return {
    rejected: [...rejected],
    form(row, column) {
      const own = single.get(cellName(row, column)) ?? {};
      const align = own.align ?? aligns[column] ?? "none";
      const width = own.width ? toWidth(own.width) : columns[column];
      const attrs = {
        ...(align !== "none" && { align: align as Align }),
        ...(width && { colwidth: [width] as [number] }),
      };
      const isHead = own.header
        ? own.header === "yes"
        : isHeader(header, row, column);
      return {
        type: isHead ? "tableHeader" : "tableCell",
        ...(Object.keys(attrs).length > 0 && { attrs }),
      };
    },
  };
}
