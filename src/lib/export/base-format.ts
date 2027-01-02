import type {
  BaseField,
  BaseFieldOption,
  ExportedEntry,
  NamedTable,
} from "@/lib/bases";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import type { FormulaType } from "@/lib/formulas/types";
import type { SourceField, SourceValue } from "@/lib/import/bases/format";
import { OWN_CSV_MARKER, joinList } from "@/lib/import/own-csv";
import { csvLine } from "./tasks-csv";

/**
 * How the fields and entries of a base read in base.json, see src/lib/import/bases/format.ts, and in the CSV of
 * their table. Without database access.
 */

type Named = { id: string; name: string };

const UNNAMED = "Ohne Namen";
const NAME_MAX_LENGTH = 200;
/** The name of an account, which knows no such limit as the format has. */
export const exportedName = (name: string) =>
  name.trim().slice(0, NAME_MAX_LENGTH).trim().toWellFormed() || UNNAMED;

/** A field with what it takes to write its values. */
export type Column = {
  field: BaseField;
  /** Of the field itself, in their order, inactive ones included. */
  options: BaseFieldOption[];
  /** By id, of the field itself or of the one that a lookup reads. */
  optionNames: ReadonlyMap<string, string>;
  /** What the values of a lookup are ids of, null for values that read as they are. */
  reads: "option" | "person" | null;
  /** Whether a link leads to entries that are in the file. */
  isInside: boolean;
};

const PERSONS: readonly BaseFieldType[] = [
  "person",
  "created_by",
  "updated_by",
];

export function toColumn(
  field: BaseField,
  /** The base whose tables are all in the file, null for a table by itself. */
  within: string | null,
  options: BaseFieldOption[],
  /** Of the field that a lookup reads, when that has some. */
  readOptions: BaseFieldOption[] = [],
): Column {
  const read = field.lookup?.target?.type;
  return {
    field,
    options,
    optionNames: new Map(
      [...options, ...readOptions].map(({ id, name }) => [id, name]),
    ),
    reads: !read
      ? null
      : hasOptions(read)
        ? "option"
        : PERSONS.includes(read)
          ? "person"
          : null,
    isInside: within !== null && field.link?.target?.baseId === within,
  };
}

/** The type that the results of a formula have in the format. */
function resultType(result: FormulaType | null): string {
  if (!result) return "text";
  switch (result.kind) {
    case "boolean":
      return "checkbox";
    case "date":
      return result.time ? "datetime" : "date";
    default:
      return result.kind;
  }
}
const resultFormat = (result: FormulaType | null) => {
  const item = result?.kind === "list" ? result.of : result;
  return item?.kind === "number" ? item.format : null;
};

/** What fields lead to outside of the file, by name. */
export type Names = {
  tables: ReadonlyMap<string, NamedTable>;
  fields: ReadonlyMap<string, Named>;
};

/** The fields of a table, all of them: each column is judged by the others. */
export const exportedFields = (
  columns: Column[],
  within: string | null,
  names: Names,
): SourceField[] =>
  columns.map((column) => {
    const { lookup, ...field } = exportedField(column, within, names);
    // Its link is in the trash. Without one the format knows no lookup.
    return lookup && !columns.some(({ field: { id } }) => id === lookup.link)
      ? { ...field, type: "text", sourceType: "lookup" }
      : { ...field, ...(lookup && { lookup }) };
  });

function exportedField(
  { field, options, isInside }: Column,
  within: string | null,
  names: Names,
): SourceField {
  const { type, link, lookup, formula, label } = field;
  const outside = (
    target: { baseId: string; tableId: string; fieldId: string | null } | null,
  ) => {
    const table =
      target && target.baseId !== within && names.tables.get(target.tableId);
    if (!table) return {};
    const other = target.fieldId && names.fields.get(target.fieldId);
    return {
      outside: {
        base: table.base,
        table: { id: table.id, name: table.name },
        ...(other && { field: { id: other.id, name: other.name } }),
      },
    };
  };
  const target = lookup?.target ?? null;
  return {
    id: field.id,
    name: field.name,
    description: field.description,
    type: formula ? resultType(formula.result) : type,
    ...(formula && { sourceType: "formula", formula: formula.stored }),
    format: field.format ?? resultFormat(formula?.result ?? null),
    required: field.required,
    defaultValue: field.defaultValue,
    ...(field.conversion && { conversion: field.conversion }),
    ...(hasOptions(type) && {
      options: options.map(({ id, name, color, icon, active }) => ({
        id,
        name,
        color,
        ...(icon && { icon }),
        active,
      })),
    }),
    ...(link && {
      link: {
        kind: link.kind,
        multiple: link.multiple,
        table: isInside ? link.target!.tableId : null,
        otherSide: isInside ? link.target!.fieldId : null,
        ...outside(link.target),
      },
    }),
    ...(lookup && {
      lookup: {
        link: lookup.linkFieldId,
        aggregation: lookup.aggregation,
        field: target && target.baseId === within ? target.fieldId : null,
        ...outside(target),
        ...(target && target.baseId !== within && { type: target.type }),
      },
    }),
    ...(label !== null && { label }),
  };
}

const isReading = (column: Column, value: unknown) =>
  column.reads !== null && typeof value === "string";

/** The accounts that the values of the entry name. */
export const accountsIn = (entry: ExportedEntry, columns: Column[]) =>
  columns.flatMap((column) => {
    const { id, type } = column.field;
    return PERSONS.includes(type) || column.reads === "person"
      ? [entry.values[id]]
          .flat()
          .filter((value): value is string => typeof value === "string")
      : [];
  });

/** For a link or file field without a value: whether there is something that the reader does not get. */
const lacksAll = ({ links, files }: ExportedEntry, id: string) =>
  Boolean(
    links?.[id]?.hidden || files?.[id]?.hidden || files?.[id]?.unavailable,
  );

/** The value as the format has it, undefined when nothing can be said about it. */
function exportedValue(
  entry: ExportedEntry,
  column: Column,
  people: ReadonlyMap<string, string>,
): SourceValue | undefined {
  const { id, type, conversion, lookup } = column.field;
  const value = entry.values[id];
  if (type === "file" || type === "link") {
    const ids = (value as string[] | undefined) ?? [];
    // An empty list says that there is nothing, and whoever imports it would empty the field.
    if (ids.length === 0 && lacksAll(entry, id)) return undefined;
    return type === "file" || column.isInside
      ? ids
      : (entry.links?.[id]?.targets ?? []).map(({ id, name }) => ({
          id,
          name,
        }));
  }
  if (value === undefined) {
    const isUnknown =
      conversion !== null ||
      entry.formulas?.[id] ||
      entry.lookups?.[id]?.hidden ||
      (type === "lookup" && !lookup?.aggregation);
    return isUnknown ? undefined : null;
  }
  if (!Array.isArray(value)) return value;
  return value.map((item) => {
    if (!isReading(column, item)) return item;
    const names = column.reads === "person" ? people : column.optionNames;
    return { id: item as string, name: names.get(item as string) ?? null };
  });
}

/** By field id, without zeros; undefined when none is left. */
function counted(counts: [id: string, count: number | undefined][]) {
  const found = counts.filter(([, count]) => count);
  return found.length > 0
    ? (Object.fromEntries(found) as Record<string, number>)
    : undefined;
}

const hiddenIn = (entry: ExportedEntry, { field: { id, type } }: Column) =>
  type === "link"
    ? entry.links?.[id]?.hidden
    : type === "file"
      ? entry.files?.[id]?.hidden
      : entry.lookups?.[id]?.hidden;

export function exportedEntry(
  entry: ExportedEntry,
  columns: Column[],
  people: ReadonlyMap<string, string>,
  /** Whether the reader may know who worked on it and when. */
  seesHistory: boolean,
) {
  const ids = columns.map(({ field }) => field.id);
  const { attachments, formulas = {} } = entry;
  const hasAttachments =
    attachments.files.length + attachments.hidden + attachments.unavailable > 0;
  return {
    id: entry.id,
    description: entry.description,
    values: Object.fromEntries(
      columns.flatMap((column) => {
        const value =
          column.field.type === "button"
            ? undefined
            : exportedValue(entry, column, people);
        return value === undefined ? [] : [[column.field.id, value]];
      }),
    ),
    hidden: counted(
      columns.map((column) => [column.field.id, hiddenIn(entry, column)]),
    ),
    more: counted(ids.map((id) => [id, entry.lookups?.[id]?.more])),
    unavailable: counted(ids.map((id) => [id, entry.files?.[id]?.unavailable])),
    ...(Object.keys(formulas).length > 0 && { formulas }),
    ...(hasAttachments && {
      attachments: {
        ...attachments,
        files: attachments.files.map(({ id }) => id),
      },
    }),
    ...(seesHistory && {
      createdAt: entry.createdAt,
      createdBy: entry.createdBy,
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
    }),
  };
}

const DELIMITER = ";";
/** A button has no value. */
const isShown = ({ field }: Column) => field.type !== "button";
const canHide = ({ field }: Column) =>
  ["link", "lookup", "file"].includes(field.type);

/** With a byte order mark, without which Excel does not read UTF-8. */
export const csvHeader = (columns: Column[]) =>
  `\ufeff${csvLine(
    [
      OWN_CSV_MARKER,
      ...columns.filter(isShown).map(({ field }) => field.name),
      "Beschreibung",
      ...(columns.some(canHide) ? ["Verborgene Werte"] : []),
    ],
    DELIMITER,
  )}`;

function csvCell(
  entry: ExportedEntry,
  column: Column,
  people: ReadonlyMap<string, string>,
): string {
  const { id, type } = column.field;
  if (type === "link") {
    const { targets = [] } = entry.links?.[id] ?? {};
    return joinList(targets.map(({ name }) => name ?? UNNAMED));
  }
  if (type === "file") {
    return joinList((entry.files?.[id]?.files ?? []).map(({ name }) => name));
  }
  const text = (value: string | number | boolean) => {
    if (typeof value === "boolean") return value ? "ja" : "nein";
    if (typeof value === "number") return String(value).replace(".", ",");
    if (hasOptions(type) || column.reads === "option") {
      return column.optionNames.get(value) ?? "";
    }
    return PERSONS.includes(type) || column.reads === "person"
      ? (people.get(value) ?? "")
      : value;
  };
  const value = entry.values[id] ?? null;
  if (Array.isArray(value))
    return joinList(value.map(text).filter((name) => name !== ""));
  return value === null ? "" : text(value);
}

export function csvRow(
  entry: ExportedEntry,
  columns: Column[],
  people: ReadonlyMap<string, string>,
): string {
  const hidden = columns.reduce(
    (sum, column) => sum + (hiddenIn(entry, column) ?? 0),
    0,
  );
  return csvLine(
    [
      entry.id,
      ...columns
        .filter(isShown)
        .map((column) => csvCell(entry, column, people)),
      entry.description,
      ...(columns.some(canHide) ? [hidden > 0 ? String(hidden) : ""] : []),
    ],
    DELIMITER,
  );
}
