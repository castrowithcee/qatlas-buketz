/**
 * What the CSV export of Buketz writes and its import takes back. Without database access.
 */

/** Header of the id column. It marks a file of Buketz; no other file is changed by the import. */
export const BUKETZ_CSV_MARKER = "ID (Buketz CSV 1)";

/*
 * A spreadsheet runs a cell that starts with one of these as a formula. An apostrophe starts it
 * too, so that the protection can be told apart from the text. It also goes where a wrong delimiter
 * would start a cell. After a line break, "- " stays as it is, so that Markdown lists stay clean.
 */
const RISK =
  /(?<=^|[,;\t])(?=['=+\-@\t\r＝＋－＠])|(?<=[\r\n])(?!- )(?=['=+\-@\t\r＝＋－＠])/g;

export const protectCell = (value: string) => value.replace(RISK, "'");

/** Every apostrophe at the start of a cell, also a possible one, was put there by protectCell. */
export const unprotectCell = (value: string) =>
  value.replace(/(?<=^|[,;\t\r\n])'/g, "");

/** Several names in one cell, whatever they hold. */
export const joinList = (entries: string[]) =>
  entries.map((entry) => entry.replace(/[\\|]/g, "\\$&")).join("|");

export const splitList = (cell: string) =>
  (cell.match(/(?:\\[^]|[^\\|])+/g) ?? []).map((entry) =>
    entry.replace(/\\([^])/g, "$1"),
  );
