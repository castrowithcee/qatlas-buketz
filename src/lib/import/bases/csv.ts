import {
  readDate,
  readNumber,
  readYesNo,
  SLASH_DATES,
  splitUnit,
  type SlashDates,
} from "@/lib/bases/cell-text";
import type { NumberFormat } from "@/lib/bases/fields";
import { normalizeEntryName } from "@/lib/catalogs/rules";
import { checkFieldValue, hasOptions } from "@/lib/fields/value";
import { BUKETZ_CSV_MARKER, splitList } from "../buketz-csv";
import type { SkippedRow } from "../columns";
import { CsvError, openCsv, type CsvDelimiter } from "../csv";
import { storable } from "../format";
import {
  entrySchema,
  type BaseStructure,
  type SourceEntry,
  type SourceField,
  type SourceValue,
} from "./format";
import {
  MAX_BASE_ENTRIES,
  MAX_BASE_PERSONS,
  MAX_ENTRY_BYTES,
  MAX_FIELD_OPTIONS,
} from "./rules";

/**
 * Turns a CSV file into one table of the open format. A cell that does not fit the type of its column
 * stays as text, so that the preview names it at its entry and the rest of the row comes. Without
 * database access. Messages must not repeat what the file holds.
 */

export const CSV_FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
  "url",
  "email",
] as const;
export type CsvFieldType = (typeof CSV_FIELD_TYPES)[number];
export const CSV_ENTRY_PARTS = ["originId", "description"] as const;
export type CsvEntryPart = (typeof CSV_ENTRY_PARTS)[number];

/** column counts from 1. */
export type BaseCsvColumn = { column: number } & (
  | { to: CsvEntryPart }
  | {
      to: "field";
      name?: string;
      type: CsvFieldType;
      format?: NumberFormat | null;
    }
);
/** What the text of a cell means. */
export type CsvReading = {
  delimiter?: CsvDelimiter;
  decimalSeparator: "," | ".";
  slashDates?: SlashDates;
  /** Between several options of a cell. */
  listSeparator: string;
};
export type BaseCsvOptions = CsvReading & {
  tableName: string;
  columns: BaseCsvColumn[];
};
/** The table of a CSV file has no id of its own, its source says all. */
export const CSV_TABLE = "csv";

const EXAMPLES = 3;
const EXAMPLE_MAX_LENGTH = 200;
const MAX_SUGGESTED_OPTIONS = 20;
const OPTION_MAX_LENGTH = 60;
const LONG_TEXT_FROM = 300;
const ID_NAMES = new Set(["id", "originid", "herkunftsid", "key", "rowid"]);
const CURRENCY: Record<string, string> = { "€": "EUR", $: "USD", "£": "GBP" };

export type AnalyzedColumn = {
  column: number;
  name: string;
  examples: string[];
  /** What the column suggests. */
  to: CsvEntryPart | "field";
  type: CsvFieldType;
  format: NumberFormat | null;
};
export type CsvAnalysis = {
  delimiter: CsvDelimiter;
  rows: number;
  decimalSeparator: "," | ".";
  slashDates: SlashDates;
  /** Only of an export of Buketz, which separates lists with |. */
  listSeparator?: "|";
  columns: AnalyzedColumn[];
};

/** Which types all values of a column fit so far. */
type Seen = {
  filled: number;
  examples: string[];
  /** The distinct values, null once there are too many for options. */
  values: Map<string, number> | null;
  /** Only of the column that its name suggests for it, null once two rows have the same one. */
  ids: Set<string> | null;
  yesNo: boolean;
  dates: Record<SlashDates, boolean>;
  numbers: Record<"," | ".", boolean>;
  units: Set<string>;
  email: boolean;
  url: boolean;
  isLong: boolean;
};
const NO_REFERENCES = {
  optionIds: new Set<string>(),
  accountIds: new Set<string>(),
};
const fits = (type: "email" | "url", text: string) =>
  checkFieldValue(type, text, NO_REFERENCES).ok;
/** A number that would lose its zeros or its last digits, such as a postal code or a phone number. */
const isCode = (digits: string) =>
  /^\+|^-?0\d/.test(digits) || digits.replace(/\D/g, "").length > 15;

function look(seen: Seen, text: string): void {
  seen.filled += 1;
  if (seen.examples.length < EXAMPLES) {
    seen.examples.push(text.slice(0, EXAMPLE_MAX_LENGTH).toWellFormed());
  }
  if (seen.values) {
    seen.values.set(text, (seen.values.get(text) ?? 0) + 1);
    if (
      seen.values.size > MAX_SUGGESTED_OPTIONS ||
      text.length > OPTION_MAX_LENGTH
    ) {
      seen.values = null;
    }
  }
  if (seen.ids?.has(text) || text.length > 200) seen.ids = null;
  seen.ids?.add(text);
  seen.isLong ||= text.length > LONG_TEXT_FROM || text.includes("\n");
  seen.yesNo &&= readYesNo(text) !== null;
  for (const order of SLASH_DATES) {
    seen.dates[order] &&= readDate(text, order) !== null;
  }
  seen.email &&= fits("email", text);
  seen.url &&= fits("url", text);
  if (seen.numbers[","] || seen.numbers["."]) {
    const { digits, unit } = splitUnit(text);
    seen.units.add(unit ?? "");
    const code = isCode(digits);
    for (const decimal of [",", "."] as const) {
      seen.numbers[decimal] &&=
        !code && readNumber(digits, null, decimal) !== null;
    }
  }
}

/** Of a column of numbers: one unit that all of them have, else none. */
function formatOf(units: Set<string>): NumberFormat | null | undefined {
  const [unit = ""] = units;
  if (units.size > 1) return undefined;
  if (unit === "") return null;
  if (unit === "%") return { kind: "percent" };
  const currency = CURRENCY[unit] ?? unit;
  return /^[A-Z]{3}$/.test(currency)
    ? { kind: "currency", currency }
    : undefined;
}

function suggestType(
  seen: Seen,
  decimal: "," | ".",
  slashes: SlashDates,
  isFirst: boolean,
): { type: CsvFieldType; format: NumberFormat | null } {
  const as = (type: CsvFieldType, format: NumberFormat | null = null) => ({
    type,
    format,
  });
  if (seen.filled === 0) return as("text");
  if (seen.yesNo) return as("checkbox");
  if (seen.dates[slashes]) return as("date");
  const format = formatOf(seen.units);
  if (seen.numbers[decimal] && format !== undefined)
    return as("number", format);
  if (seen.email) return as("email");
  if (seen.url) return as("url");
  // The first one names the entry. Every option has to come often enough to look like one.
  if (!isFirst && seen.values && seen.filled >= seen.values.size * 3) {
    return as("single_select");
  }
  return as(seen.isLong ? "long_text" : "text");
}

/** What the file looks like, for the choice of the columns. */
export function analyzeBaseCsv(
  text: string,
  delimiter?: CsvDelimiter,
): CsvAnalysis {
  const file = openCsv(text, delimiter, MAX_BASE_ENTRIES);
  const marked = file.header.indexOf(BUKETZ_CSV_MARKER);
  const isBuketz = marked >= 0;
  const named = isBuketz
    ? marked
    : file.header.findIndex((name) =>
        ID_NAMES.has(name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")),
      );
  const columns = file.header.map((_, index): Seen => ({
    filled: 0,
    examples: [],
    values: new Map(),
    ids: index === named ? new Set() : null,
    yesNo: true,
    dates: { "dd/mm/yyyy": true, "mm/dd/yyyy": true },
    numbers: { ",": true, ".": true },
    units: new Set(),
    email: true,
    url: true,
    isLong: false,
  }));
  let rows = 0;
  for (const { fields } of file.rows) {
    rows += 1;
    for (const [index, seen] of columns.entries()) {
      const cell = fields[index]?.trim();
      if (cell) look(seen, cell);
    }
  }
  // Told by the columns that only one reading fits.
  const only = <K extends string>(one: K, other: K, of: "numbers" | "dates") =>
    columns.some((seen) => {
      const read = seen[of] as Record<string, boolean>;
      return seen.filled > 0 && read[one] && !read[other];
    });
  const decimalSeparator =
    isBuketz ||
    only(",", ".", "numbers") ||
    (file.delimiter === ";" && !only(".", ",", "numbers"))
      ? ","
      : ".";
  const slashDates = only("mm/dd/yyyy", "dd/mm/yyyy", "dates")
    ? "mm/dd/yyyy"
    : "dd/mm/yyyy";
  const isId = columns[named]?.ids?.size === rows && rows > 0;
  const id = isId ? named : -1;
  const first = columns.findIndex((_, index) => index !== id);
  return {
    delimiter: file.delimiter,
    rows,
    decimalSeparator,
    slashDates,
    ...(isBuketz && { listSeparator: "|" as const }),
    columns: columns.map((seen, index) => ({
      column: index + 1,
      name: file.header[index]!,
      examples: seen.examples,
      to: index === id ? "originId" : "field",
      ...(index === id
        ? { type: "text" as const, format: null }
        : suggestType(seen, decimalSeparator, slashDates, index === first)),
    })),
  };
}

type Column = BaseCsvColumn & { field: SourceField | null };

/** Checks the columns against the header row and makes their fields. */
function chooseColumns(options: BaseCsvOptions, header: string[]): Column[] {
  const taken = new Set<number>();
  const parts = new Set<string>();
  const ids = new Set<string>();
  const columns = options.columns.map((entry, index): Column => {
    const refuse = (property: string, message: string) =>
      new CsvError(message, `columns.${index}.${property}`);
    if (entry.column > header.length) {
      throw refuse("column", "The file has no such column.");
    }
    if (taken.has(entry.column)) {
      throw refuse("column", "The column is named twice.");
    }
    taken.add(entry.column);
    if (entry.to !== "field") {
      if (parts.has(entry.to)) {
        throw refuse("to", "Another column goes there already.");
      }
      parts.add(entry.to);
      return { ...entry, field: null };
    }
    const name =
      normalizeEntryName(
        entry.name ?? header[entry.column - 1]!.slice(0, 100),
      ) ?? `Spalte ${entry.column}`;
    // Of the header, so that it stays the same when only the name of the field changes.
    const own = header[entry.column - 1]!.slice(0, 90).trim() || "column";
    let id = own;
    for (let count = 2; ids.has(id); count++) id = `${own} (${count})`;
    ids.add(id);
    return {
      ...entry,
      field: {
        id,
        name,
        type: entry.type,
        ...(entry.type === "number" &&
          entry.format && { format: entry.format }),
        ...(hasOptions(entry.type) && { options: [] }),
      },
    };
  });
  if (ids.size === 0) {
    throw new CsvError("At least one column has to become a field.", "columns");
  }
  return columns;
}

/** Options and persons have no ids in a CSV file, their names take that place. */
const nameId = (text: string) =>
  storable(text) ? normalizeEntryName(text) : null;

/** The value that the cell stands for, or its text when it does not fit. */
function readCell(
  { type, format }: SourceField,
  raw: string,
  { decimalSeparator, slashDates, listSeparator }: CsvReading,
  isBuketz: boolean,
): SourceValue {
  const text = raw.trim();
  if (text === "") return null;
  switch (type) {
    case "number":
      return (
        readNumber(text, (format as NumberFormat) ?? null, decimalSeparator) ??
        text
      );
    case "date":
      return readDate(text, slashDates) ?? text;
    case "checkbox":
      return readYesNo(text) ?? text;
    case "single_select":
    case "person":
      return nameId(text) ?? text;
    case "multi_select":
      return [
        ...new Set(
          (isBuketz && listSeparator === "|"
            ? splitList(text)
            : text.split(listSeparator)
          ).flatMap((part) => {
            const name = part.trim();
            return name === "" ? [] : (nameId(name) ?? name);
          }),
        ),
      ];
    case "url":
    case "email":
      return text;
  }
  return raw;
}

export type BaseCsvImport = {
  structure: BaseStructure;
  /** Names of the columns that are not taken over. */
  unmappedColumns: string[];
  /** Whether another import of the file would make every entry again. */
  missingOriginId: boolean;
  /** Reads the file once more. skip is told of every row that is left out. */
  entries: (skip: (row: SkippedRow) => void) => Generator<SourceEntry>;
};

/** newId makes the ids of an import whose file has none, unique for it. */
export function readBaseCsv(
  text: string,
  options: BaseCsvOptions,
  newId: () => string,
): BaseCsvImport {
  const open = () => openCsv(text, options.delimiter, MAX_BASE_ENTRIES);
  const { header, rows } = open();
  const columns = chooseColumns(options, header);
  const isBuketz = header.includes(BUKETZ_CSV_MARKER);
  const isUsable = ({ broken, count }: { broken: boolean; count: number }) =>
    !broken && count === header.length;

  const names = columns.flatMap(({ field, column }) =>
    field && (hasOptions(field.type as CsvFieldType) || field.type === "person")
      ? [{ field, column, found: new Set<string>() }]
      : [],
  );
  const persons = new Set<string>();
  if (names.length > 0) {
    for (const record of rows) {
      if (!isUsable(record)) continue;
      for (const { field, column, found } of names) {
        const value = readCell(
          field,
          record.fields[column - 1]!,
          options,
          isBuketz,
        );
        for (const name of [value].flat()) {
          // A longer one is no name, the preview tells of it.
          if (typeof name !== "string" || nameId(name) === null) continue;
          (field.type === "person" ? persons : found).add(name);
        }
        if (found.size > MAX_FIELD_OPTIONS) {
          throw new CsvError(
            `More than ${MAX_FIELD_OPTIONS} different options. Take text for this column.`,
            `columns.${columns.findIndex((one) => one.column === column)}.type`,
          );
        }
      }
      if (persons.size > MAX_BASE_PERSONS) {
        throw new CsvError(
          `More than ${MAX_BASE_PERSONS} different persons. Take text for these columns.`,
          "columns",
        );
      }
    }
  }
  const named = (all: Set<string>) =>
    [...all].map((name) => ({ id: name, name }));
  for (const { field, found } of names) {
    if (field.type !== "person") field.options = named(found);
  }

  const originId = columns.find(({ to }) => to === "originId")?.column;
  const about = columns.find(({ to }) => to === "description")?.column;
  const prefix = originId === undefined ? newId() : "";
  function* entries(skip: (row: SkippedRow) => void): Generator<SourceEntry> {
    const seen = new Set<string>();
    for (const record of open().rows) {
      const { line, fields, count } = record;
      const leaveOut = (column: number | null, reason: string) =>
        skip({
          line,
          column,
          name: column === null ? null : header[column - 1]!,
          reason,
        });
      if (record.broken) {
        leaveOut(null, "Text follows a closing quote.");
        continue;
      }
      if (count !== header.length) {
        leaveOut(null, `Expected ${header.length} values, found ${count}.`);
        continue;
      }
      const id =
        originId === undefined
          ? `${prefix}-${line}`
          : fields[originId - 1]!.trim();
      if (seen.has(id)) {
        leaveOut(originId!, "It is there twice.");
        continue;
      }
      const parsed = entrySchema.safeParse({
        id,
        ...(about !== undefined && { description: fields[about - 1] }),
        values: Object.fromEntries(
          columns.flatMap(({ field, column }) =>
            field
              ? [
                  [
                    field.id,
                    readCell(field, fields[column - 1]!, options, isBuketz),
                  ],
                ]
              : [],
          ),
        ),
      });
      if (!parsed.success) {
        const [property, key] = parsed.error.issues[0]!.path;
        const column =
          property === "id"
            ? originId
            : property === "description"
              ? about
              : columns.find(({ field }) => field && field.id === key)?.column;
        leaveOut(column ?? null, parsed.error.issues[0]!.message);
        continue;
      }
      if (Buffer.byteLength(JSON.stringify(parsed.data)) > MAX_ENTRY_BYTES) {
        leaveOut(null, `A row takes at most ${MAX_ENTRY_BYTES} bytes.`);
        continue;
      }
      seen.add(id);
      yield parsed.data;
    }
  }
  return {
    structure: {
      base: { name: options.tableName },
      persons: named(persons),
      files: [],
      tables: [
        {
          id: CSV_TABLE,
          name: options.tableName,
          fields: columns.flatMap(({ field }) => field ?? []),
          entryCount: 0,
        },
      ],
      ignored: [],
      notTaken: [],
    },
    unmappedColumns: header.filter(
      (_, index) => !columns.some(({ column }) => column === index + 1),
    ),
    missingOriginId: originId === undefined,
    entries,
  };
}
