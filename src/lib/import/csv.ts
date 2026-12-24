import { BUKETZ_CSV_MARKER, unprotectCell } from "./buketz-csv";
import { IMPORT_MAX_TASKS } from "./format";

/**
 * Reads CSV as RFC 4180 describes it, with comma, semicolon or tab, in one pass. Without database
 * access. Messages must not repeat what the file holds, because refusals are stored.
 */

export const CSV_DELIMITERS = [",", ";", "\t"] as const;
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];
export const CSV_MAX_COLUMNS = 200;
const NAME_MAX_LENGTH = 200;

/** Why the file or a setting for it cannot be used at all. */
export class CsvError extends Error {
  constructor(
    message: string,
    readonly field: string = "file",
    readonly tooLarge = false,
  ) {
    super(message);
  }
}

export type CsvRecord = {
  /** Line of the file in which the record starts, from 1. */
  line: number;
  /** At most CSV_MAX_COLUMNS of them, count tells how many there are. */
  fields: string[];
  count: number;
  /** Text follows a closing quote. */
  broken: boolean;
};

/** The text of a file in UTF-8, without its byte order mark. */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new CsvError("The file is not valid UTF-8. Save it as UTF-8.");
  }
}

function lineBreaks(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10 || (code === 13 && text.charCodeAt(i + 1) !== 10)) count++;
  }
  return count;
}

/** The records of the text. Those without any value are left out. */
export function* readCsv(
  text: string,
  delimiter: CsvDelimiter,
): Generator<CsvRecord> {
  const plain = new RegExp(`[^${delimiter}\r\n]*`, "y");
  let position = 0;
  let line = 1;
  const unquoted = () => {
    plain.lastIndex = position;
    const [value] = plain.exec(text)!;
    position += value.length;
    return value;
  };
  const quoted = () => {
    const start = position + 1;
    let end = text.indexOf('"', start);
    let escaped = false;
    while (end >= 0 && text[end + 1] === '"') {
      escaped = true;
      end = text.indexOf('"', end + 2);
    }
    if (end < 0) {
      throw new CsvError(
        `The quoted value that starts in line ${line} is never closed.`,
      );
    }
    position = end + 1;
    const value = text.slice(start, end);
    line += lineBreaks(value);
    return escaped ? value.replaceAll('""', '"') : value;
  };

  while (position < text.length) {
    const record: CsvRecord = { line, fields: [], count: 0, broken: false };
    let blank = true;
    for (;;) {
      let value: string;
      if (text[position] === '"') {
        value = quoted();
        if (unquoted() !== "") record.broken = true;
      } else {
        value = unquoted();
      }
      if (value !== "") blank = false;
      if (record.count < CSV_MAX_COLUMNS) record.fields.push(value);
      record.count += 1;
      if (text[position] !== delimiter) break;
      position += 1;
    }
    if (position < text.length) {
      position += text.startsWith("\r\n", position) ? 2 : 1;
      line += 1;
    }
    if (!blank || record.broken) yield record;
  }
}

/** The delimiter that splits the header row into the most columns, a comma when none does. */
export function detectDelimiter(text: string): CsvDelimiter {
  let best: CsvDelimiter = ",";
  let score = 0;
  for (const delimiter of CSV_DELIMITERS) {
    let header: CsvRecord | undefined;
    try {
      header = readCsv(text, delimiter).next().value ?? undefined;
    } catch {
      continue;
    }
    if (!header) continue;
    // One that leaves text after a quote only counts when no other one reads the row.
    const value = header.broken ? 1 : header.count + 1;
    if (value > score) [best, score] = [delimiter, value];
  }
  return best;
}

/**
 * The header row, fit to be stored, and the data rows one by one. Ends with an error beyond the
 * rows that one import takes.
 */
export function openCsv(
  text: string,
  delimiter?: CsvDelimiter,
  maxRows = IMPORT_MAX_TASKS,
) {
  const used = delimiter ?? detectDelimiter(text);
  const records = readCsv(text, used);
  const first = records.next();
  if (first.done) throw new CsvError("The file has no header row.");
  if (first.value.broken) {
    throw new CsvError(
      "Text follows a closing quote in the header row. Check the delimiter.",
    );
  }
  if (first.value.count > CSV_MAX_COLUMNS) {
    throw new CsvError(`At most ${CSV_MAX_COLUMNS} columns.`);
  }
  const buketz = first.value.fields.includes(BUKETZ_CSV_MARKER);
  const header = first.value.fields.map((name) =>
    (buketz ? unprotectCell(name) : name)
      .replaceAll("\0", "")
      .trim()
      .slice(0, NAME_MAX_LENGTH)
      .toWellFormed(),
  );
  function* rows() {
    let count = 0;
    for (const record of records) {
      if (++count > maxRows) {
        throw new CsvError(
          `At most ${maxRows} rows. Split the file into several imports.`,
        );
      }
      if (buketz) record.fields = record.fields.map(unprotectCell);
      yield record;
    }
  }
  return { delimiter: used, header, rows: rows(), buketz };
}
