import { fromLocalTime } from "@/lib/tasks/local-time";
import {
  normalizeTaskDate,
  type Priority,
  type TaskDate,
} from "@/lib/tasks/rules";
import { BUKETZ_CSV_MARKER, splitList } from "./buketz-csv";
import { CsvError, openCsv, type CsvDelimiter } from "./csv";
import {
  IMPORT_FORMAT_VERSION,
  IMPORT_MAX_BYTES,
  importFormatSchema,
  taskSchema,
  type TaskImportFile,
} from "./format";

/**
 * Turns the rows of a CSV file into the open import format. What a task may hold is checked by the
 * format alone. Without database access. Messages must not repeat what the file holds.
 */

export const CSV_ATTRIBUTES = [
  "title",
  "description",
  "status",
  "type",
  "priority",
  "labels",
  "assignee",
  "planned",
  "deadline",
  "milestone",
  "originId",
  "parent",
  "blockedBy",
] as const;
export type CsvAttribute = (typeof CSV_ATTRIBUTES)[number];
/** How the text of a column becomes a value of a custom field. */
export const CSV_VALUE_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "list",
] as const;
export const CSV_DATE_FORMATS = [
  "yyyy-mm-dd",
  "dd.mm.yyyy",
  "dd/mm/yyyy",
  "mm/dd/yyyy",
] as const;
const MAX_CUSTOM_FIELDS = 100;
const EXAMPLES = 3;
const EXAMPLE_MAX_LENGTH = 200;

/** column counts from 1. */
export type CsvColumn = { column: number } & (
  | { to: CsvAttribute }
  | {
      to: "customField";
      name?: string;
      type?: (typeof CSV_VALUE_TYPES)[number];
    }
);
export type CsvOptions = {
  source: string;
  delimiter?: CsvDelimiter;
  columns: CsvColumn[];
  dateFormat: (typeof CSV_DATE_FORMATS)[number];
  timeZone?: string;
  listSeparator: string;
  decimalSeparator: "." | ",";
  priorityValues: { source: string; priority: Priority }[];
  booleanValues: { source: string; value: boolean }[];
};
/** A row that is left out. column and name are null when it concerns the whole row. */
export type SkippedRow = {
  line: number;
  column: number | null;
  name: string | null;
  reason: string;
};
export type CsvImport = {
  unmappedColumns: string[];
  missingOriginId: boolean;
  skipped: SkippedRow[];
};

const SUGGESTED: Record<CsvAttribute, string> = {
  title: "title titel name subject betreff summary zusammenfassung",
  description: "description beschreibung",
  status: "status state zustand",
  type: "type typ issuetype",
  priority: "priority priorität prio",
  labels: "labels label etiketten tags",
  assignee: "assignee zuständig zuständigkeit verantwortlich assignedto",
  planned: "planned termin geplant",
  deadline: "deadline duedate fällig fälligkeit",
  milestone: "milestone meilenstein",
  originId: "id originid herkunftsid key",
  parent: "parent parentid hauptaufgabe",
  blockedBy: "blockedby dependencies abhängigkeiten blockiertvon",
};
const suggestions = new Map(
  CSV_ATTRIBUTES.flatMap((attribute) =>
    SUGGESTED[attribute].split(" ").map((name) => [name, attribute] as const),
  ),
);
const folded = (name: string) => name.trim().toLowerCase();

/** What the file looks like, for the choice of the mapping. Stores nothing. */
export function analyzeCsv(text: string, delimiter?: CsvDelimiter) {
  const file = openCsv(text, delimiter);
  const taken = new Set<CsvAttribute>();
  const columns = file.header.map((name, index) => {
    const attribute =
      name === BUKETZ_CSV_MARKER
        ? "originId"
        : suggestions.get(folded(name).replace(/[\s_-]/g, ""));
    const suggestion = attribute && !taken.has(attribute) ? attribute : null;
    if (suggestion) taken.add(suggestion);
    return {
      column: index + 1,
      name,
      examples: [] as string[],
      suggestion,
    };
  });
  let rows = 0;
  for (const { fields } of file.rows) {
    rows += 1;
    for (const { examples, column } of columns) {
      const value = fields[column - 1]?.trim();
      if (value && examples.length < EXAMPLES) {
        examples.push(value.slice(0, EXAMPLE_MAX_LENGTH).toWellFormed());
      }
    }
  }
  return { delimiter: file.delimiter, rows, columns };
}

/** Why a value of a row cannot be used. */
class Unusable extends Error {}

const BOOLEANS: [boolean, string][] = [
  [true, "ja yes true wahr 1 x"],
  [false, "nein no false falsch 0"],
];
const PRIORITY_NAMES: Record<Priority, string> = {
  none: "none keine",
  low: "low niedrig",
  medium: "medium mittel normal",
  high: "high hoch",
  urgent: "urgent dringend critical kritisch",
};

const DATE: Record<
  CsvOptions["dateFormat"],
  [pattern: string, year: number, month: number, day: number]
> = {
  "yyyy-mm-dd": [String.raw`(\d{4})-(\d{1,2})-(\d{1,2})`, 1, 2, 3],
  "dd.mm.yyyy": [String.raw`(\d{1,2})\.(\d{1,2})\.(\d{4})`, 3, 2, 1],
  "dd/mm/yyyy": [String.raw`(\d{1,2})/(\d{1,2})/(\d{4})`, 3, 2, 1],
  "mm/dd/yyyy": [String.raw`(\d{1,2})/(\d{1,2})/(\d{4})`, 3, 1, 2],
};
const TIME = String.raw`(?:[T ]([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?`;

/** More than any date with time and time zone needs. */
const DATE_MAX_LENGTH = 200;

/** buketz: the file is an export of Buketz, which writes lists, numbers and times in its own way. */
function converters(options: CsvOptions, buketz: boolean) {
  const booleans = new Map<string, boolean>();
  for (const [value, names] of BOOLEANS) {
    for (const name of names.split(" ")) booleans.set(name, value);
  }
  for (const { source, value } of options.booleanValues) {
    booleans.set(folded(source), value);
  }
  const priorities = new Map<string, Priority>();
  for (const [priority, names] of Object.entries(PRIORITY_NAMES)) {
    for (const name of names.split(" ")) {
      priorities.set(name, priority as Priority);
    }
  }
  for (const { source, priority } of options.priorityValues) {
    priorities.set(folded(source), priority);
  }
  const [pattern, y, m, d] = DATE[options.dateFormat];
  const dated = new RegExp(`^${pattern}${TIME}$`);
  /** Without one pattern over all digits: V8 may run out of stack with a few megabytes of them. */
  const isNumber = (text: string) => {
    const parts = text.replace(/^[+-]/, "").split(options.decimalSeparator, 3);
    return parts.length < 3 && parts.every((p) => p !== "" && !/\D/.test(p));
  };

  const date = (text: string): TaskDate => {
    const invalid = new Unusable(
      `Not a date in the format ${options.dateFormat}.`,
    );
    if (text.length > DATE_MAX_LENGTH) throw invalid;
    const zoned = buketz && /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) (\S+)$/.exec(text);
    if (zoned) return { at: zoned[1]!, timeZone: zoned[2]! };
    const match = dated.exec(text);
    if (!match) throw invalid;
    const day = `${match[y]}-${match[m]!.padStart(2, "0")}-${match[d]!.padStart(2, "0")}`;
    if (!normalizeTaskDate({ date: day })) throw invalid;
    const [hour, minute, second = "00", offset] = match.slice(4);
    if (hour === undefined) return { date: day };
    const { timeZone } = options;
    if (!timeZone) {
      throw new Unusable("A time of day needs the setting timeZone.");
    }
    const clock = `${hour.padStart(2, "0")}:${minute}`;
    const at = offset
      ? `${day}T${clock}:${second}${offset}`
      : fromLocalTime({ date: day, time: clock }, timeZone);
    const instant = Date.parse(at ?? "") + (offset ? 0 : Number(second) * 1000);
    if (Number.isNaN(instant)) throw invalid;
    return { at: new Date(instant).toISOString(), timeZone };
  };
  const boolean = (text: string) => {
    const value = booleans.get(folded(text));
    if (value === undefined) {
      throw new Unusable("Not a known value for yes or no, see booleanValues.");
    }
    return value;
  };
  const priority = (text: string) => {
    const value = priorities.get(folded(text));
    if (!value) {
      throw new Unusable("Not a known priority, see priorityValues.");
    }
    return value;
  };
  const list = (text: string) =>
    (buketz ? splitList(text) : text.split(options.listSeparator))
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");

  /** The property of the format, undefined to leave it out. */
  const attribute = (to: Exclude<CsvAttribute, "originId">, raw: string) => {
    const text = raw.trim();
    switch (to) {
      case "title":
        return raw;
      case "description":
        return text === "" ? "" : raw;
      case "status":
        return text || undefined;
      case "type":
      case "assignee":
      case "parent":
        return text || null;
      case "priority":
        return text === "" ? "none" : priority(text);
      case "milestone":
        return text !== "" && boolean(text);
      case "labels":
      case "blockedBy":
        return list(text);
      case "planned":
      case "deadline":
        return text === "" ? null : date(text);
    }
  };
  /** The value of a custom field, null for an empty cell. */
  const custom = (
    type: (typeof CSV_VALUE_TYPES)[number],
    raw: string,
  ): string | number | boolean | string[] | null => {
    const text = raw.trim();
    if (type === "list") return list(text);
    if (text === "") return null;
    switch (type) {
      case "text":
        return raw;
      case "boolean":
        return boolean(text);
      case "number": {
        const value = Number(text.replace(",", "."));
        if (!(buketz || isNumber(text)) || !Number.isFinite(value)) {
          throw new Unusable(
            `Not a number with '${options.decimalSeparator}' before the decimals and no grouping.`,
          );
        }
        return value;
      }
      case "date": {
        const value = date(text);
        if (!("date" in value)) {
          throw new Unusable("A date field takes no time of day.");
        }
        return value.date;
      }
    }
  };
  return { attribute, custom };
}

/** Checks the columns against the header row and names the custom fields. */
function chosenColumns(options: CsvOptions, header: string[]) {
  const columns = new Set<number>();
  const targets = new Set<string>();
  const names = new Set<string>();
  const chosen = options.columns.map((entry, index) => {
    const refuse = (property: string, message: string) =>
      new CsvError(message, `columns.${index}.${property}`);
    if (entry.column > header.length) {
      throw refuse("column", "The file has no such column.");
    }
    if (columns.has(entry.column)) {
      throw refuse("column", "The column is mapped twice.");
    }
    columns.add(entry.column);
    if (entry.to !== "customField") {
      if (targets.has(entry.to)) {
        throw refuse("to", "Another column is mapped to it already.");
      }
      targets.add(entry.to);
      return { ...entry, name: "", type: "text" as const };
    }
    const name = (entry.name ?? header[entry.column - 1]!).trim();
    if (name === "") throw refuse("name", "The custom field needs a name.");
    if (names.has(name)) {
      throw refuse("name", "Another column is mapped to this field already.");
    }
    names.add(name);
    return { ...entry, name, type: entry.type ?? ("text" as const) };
  });
  if (names.size > MAX_CUSTOM_FIELDS) {
    throw new CsvError(
      `At most ${MAX_CUSTOM_FIELDS} custom fields.`,
      "columns",
    );
  }
  if (!targets.has("title")) {
    throw new CsvError("A column has to be mapped to title.", "columns");
  }
  for (const [index, { to }] of options.columns.entries()) {
    if ((to === "parent" || to === "blockedBy") && !targets.has("originId")) {
      throw new CsvError(
        "parent and blockedBy name tasks by their id in the source: map a column to originId as well.",
        `columns.${index}.to`,
      );
    }
  }
  return { chosen, mapped: columns, hasOriginId: targets.has("originId") };
}

/**
 * The import of a CSV text. Rows that cannot be used are listed and left out. newId makes the ids
 * of an import whose file has none, unique for it.
 */
export function convertCsv(
  text: string,
  options: CsvOptions,
  newId: () => string,
): { file: TaskImportFile; csv: CsvImport } {
  const { header, rows, buketz } = openCsv(text, options.delimiter);
  const { chosen, mapped, hasOriginId } = chosenColumns(options, header);
  const convert = converters(options, buketz);
  const idPrefix = hasOriginId ? "" : newId();
  const tasks: { line: number; task: Record<string, unknown> }[] = [];
  const skipped: SkippedRow[] = [];
  const skip = (line: number, column: number | null, reason: string) =>
    skipped.push({
      line,
      column,
      name: column === null ? null : header[column - 1]!,
      reason,
    });
  const columnOf = (to: string) =>
    chosen.find((entry) => entry.to === to)?.column ?? null;
  let bytes = 0;

  for (const record of rows) {
    const { line, fields, count } = record;
    if (record.broken) {
      skip(line, null, "Text follows a closing quote.");
      continue;
    }
    if (count !== header.length) {
      skip(line, null, `Expected ${header.length} values, found ${count}.`);
      continue;
    }
    const task: Record<string, unknown> = hasOriginId
      ? {}
      : { id: `${idPrefix}-${line}` };
    const customFields: { name: string; value: unknown }[] = [];
    const customColumns: number[] = [];
    let current = 0;
    try {
      for (const entry of chosen) {
        current = entry.column;
        const raw = fields[entry.column - 1]!;
        if (entry.to === "customField") {
          customColumns.push(entry.column);
          customFields.push({
            name: entry.name,
            value: convert.custom(entry.type, raw),
          });
        } else if (entry.to === "originId") {
          task.id = raw;
        } else {
          const value = convert.attribute(entry.to, raw);
          if (value !== undefined) task[entry.to] = value;
        }
      }
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      skip(line, current, error.message);
      continue;
    }
    if (customFields.length > 0) task.customFields = customFields;
    const issue = taskSchema.safeParse(task).error?.issues[0];
    if (issue) {
      const [property, index] = issue.path;
      const column =
        property === "customFields"
          ? (customColumns[index as number] ?? null)
          : columnOf(property === "id" ? "originId" : String(property));
      skip(line, column, issue.message);
      continue;
    }
    bytes += Buffer.byteLength(JSON.stringify(task));
    if (bytes > IMPORT_MAX_BYTES) {
      throw new CsvError(
        "The tasks of the file are too large for one import. Split it.",
        "file",
        true,
      );
    }
    tasks.push({ line, task });
  }

  const format = (entries: typeof tasks) =>
    importFormatSchema.safeParse({
      formatVersion: IMPORT_FORMAT_VERSION,
      source: options.source,
      tasks: entries.map(({ task }) => task),
    });
  let parsed = format(tasks);
  if (parsed.error) {
    const repeated = new Set<number>();
    for (const { path, message } of parsed.error.issues) {
      if (path[0] !== "tasks" || path[2] !== "id") {
        throw new CsvError(message, path.join("."));
      }
      repeated.add(path[1] as number);
      skip(tasks[path[1] as number]!.line, columnOf("originId"), message);
    }
    parsed = format(tasks.filter((_, index) => !repeated.has(index)));
  }
  if (!parsed.success) throw new CsvError(parsed.error.issues[0]!.message);
  skipped.sort((a, b) => a.line - b.line);
  if (parsed.data.tasks.length === 0) {
    const first = skipped[0];
    throw new CsvError(
      first
        ? `No row of the file can be imported. The first problem is in line ${first.line}${first.column === null ? "" : `, column ${first.column}`}: ${first.reason}`
        : "The file has no data row.",
    );
  }
  return {
    file: parsed.data,
    csv: {
      unmappedColumns: header.filter((_, index) => !mapped.has(index + 1)),
      missingOriginId: !hasOriginId,
      skipped,
    },
  };
}
