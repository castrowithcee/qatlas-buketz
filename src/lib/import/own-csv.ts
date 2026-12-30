/**
 * What the CSV export of Qatlas One writes and its import takes back. Without database access.
 */

/** Header of the id column. It marks a file of Qatlas One; no other file is changed by the import. */
export const OWN_CSV_MARKER = "ID (Qatlas One CSV 1)";
/** Files from the time under the former name, see src/lib/former-name.ts. */
const FORMER_CSV_MARKER = "ID (Buketz CSV 1)";

export const isOwnCsvMarker = (name: string) =>
  name === OWN_CSV_MARKER || name === FORMER_CSV_MARKER;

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

/*
 * Steps from mark to mark: V8 keeps a way back for each character of a repeated group once a process has
 * compiled many patterns, and runs out of stack with a few megabytes.
 */
export function splitList(cell: string) {
  const entries: string[] = [];
  let entry = "";
  let from = 0;
  for (const mark of cell.matchAll(/\\([^]?)|\|/g)) {
    entry += cell.slice(from, mark.index);
    from = mark.index + mark[0].length;
    if (mark[1] === undefined) {
      entries.push(entry);
      entry = "";
    } else {
      entry += mark[1];
    }
  }
  entries.push(entry + cell.slice(from));
  return entries.filter((name) => name !== "");
}
