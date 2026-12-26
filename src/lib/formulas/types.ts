import type { NumberFormat } from "@/lib/bases/fields";
import type { NamedKind } from "@/lib/links";

/** What a formula results in. */
export type FormulaScalarType =
  | { kind: "text" }
  | { kind: "number"; format: NumberFormat }
  /** With a time it is a moment, without one a calendar day. */
  | { kind: "date"; time: boolean }
  | { kind: "boolean" };
export type FormulaType =
  FormulaScalarType | { kind: "list"; of: FormulaScalarType };

/** Mixed currencies stay mixed, whatever is added later. */
export type Format = NumberFormat | { kind: "mixed" };

export type EntryType = {
  kind: "entry";
  to: "entry" | NamedKind;
  /** Null when it only has a name, or when the table is hidden. */
  tableId: string | null;
  /** The link fields that lead to it, from the entry of the formula. */
  paths: string[][];
};
export type ScalarType =
  | { kind: "text" }
  | { kind: "number"; format: Format }
  | { kind: "date"; time: boolean }
  | { kind: "boolean" }
  | EntryType
  /** Always empty, fits everywhere. */
  | { kind: "blank" }
  /** Hidden or wrong already, fits everywhere. */
  | { kind: "unknown" };
/** The type of any part of a formula. Lists are flat. */
export type Type = ScalarType | { kind: "list"; of: ScalarType };

export const TEXT: Type & ScalarType = { kind: "text" };
export const NUMBER: Type & ScalarType = {
  kind: "number",
  format: { kind: "plain" },
};
export const DAY: Type & ScalarType = { kind: "date", time: false };
export const MOMENT: Type & ScalarType = { kind: "date", time: true };
export const BOOLEAN: Type & ScalarType = { kind: "boolean" };
export const BLANK: Type & ScalarType = { kind: "blank" };
export const UNKNOWN: Type & ScalarType = { kind: "unknown" };

/** The type of the items of a list, or of a value that stands for a list of one. */
export const itemType = (type: Type): ScalarType =>
  type.kind === "list" ? type.of : type;

export const listOf = (type: Type): Type =>
  type.kind === "list" || type.kind === "unknown"
    ? type
    : { kind: "list", of: type };

export const isMoment = (type: Type) => {
  const item = itemType(type);
  return item.kind === "date" && item.time;
};

/** The format of a sum, and of a value that is one of several. */
export function mergeFormats(formats: Format[]): Format {
  if (formats.some(({ kind }) => kind === "mixed")) return { kind: "mixed" };
  const currencies = new Set(
    formats.flatMap((format) =>
      format.kind === "currency" ? [format.currency] : [],
    ),
  );
  if (currencies.size > 1) return { kind: "mixed" };
  for (const currency of currencies) return { kind: "currency", currency };
  return formats.length > 0 && formats.every(({ kind }) => kind === "percent")
    ? { kind: "percent" }
    : { kind: "plain" };
}

export function divideFormats(left: Format, right: Format): Format {
  if (right.kind === "plain") return left;
  return right.kind === "percent" && left.kind !== "percent"
    ? left
    : { kind: "plain" };
}

/** One type for values that can stand in for each other. Null when they are too different. */
export function unify(types: Type[]): Type | null {
  const given = types.filter(({ kind }) => kind !== "blank");
  const first = given[0];
  if (!first) return BLANK;
  if (given.some((type) => itemType(type).kind === "unknown")) return UNKNOWN;
  if (first.kind === "list") {
    if (!given.every(({ kind }) => kind === "list")) return null;
    const of = unify(given.map(itemType));
    return of && { kind: "list", of: of as ScalarType };
  }
  if (first.kind === "number") {
    const formats = given.flatMap((type) =>
      type.kind === "number" ? [type.format] : [],
    );
    return formats.length === given.length
      ? { kind: "number", format: mergeFormats(formats) }
      : null;
  }
  if (first.kind === "entry") {
    const entries = given.filter((type) => type.kind === "entry");
    if (
      entries.length === given.length &&
      entries.every(
        ({ to, tableId }) => to === first.to && tableId === first.tableId,
      )
    ) {
      return { ...first, paths: mergePaths(entries) };
    }
  }
  if (first.kind === "entry" || first.kind === "text") {
    return given.every(({ kind }) => kind === "entry" || kind === "text")
      ? TEXT
      : null;
  }
  if (!given.every(({ kind }) => kind === first.kind)) return null;
  return first.kind === "date"
    ? { kind: "date", time: given.some(isMoment) }
    : first;
}

const mergePaths = (entries: EntryType[]) => [
  ...new Map(
    entries.flatMap(({ paths }) => paths.map((path) => [path.join(), path])),
  ).values(),
];

/** What the caller sees. Null when it depends on something hidden. */
export function publicType(type: Type): FormulaType | null {
  switch (type.kind) {
    case "unknown":
      return null;
    case "list": {
      const of = publicType(type.of) as FormulaScalarType | null;
      return of && { kind: "list", of };
    }
    case "entry":
    case "blank":
      return { kind: "text" };
    case "number":
      return {
        kind: "number",
        format: type.format.kind === "mixed" ? { kind: "plain" } : type.format,
      };
    default:
      return type;
  }
}

export const isNumeric = (type: FormulaType | null): boolean =>
  type !== null && itemType(type).kind === "number";

/** The type with a format chosen for its numbers, as it is without one. */
export function withFormat<T extends FormulaType | null>(
  type: T,
  format: NumberFormat | null,
): T {
  if (!format || !type) return type;
  if (type.kind === "number") return { ...type, format };
  return type.kind === "list" && type.of.kind === "number"
    ? { ...type, of: { ...type.of, format } }
    : type;
}

/** As in "Hier steht …". */
export function describeType(type: Type): string {
  switch (type.kind) {
    case "number":
      return "eine Zahl";
    case "date":
      return "ein Datum";
    case "boolean":
      return "Ja/Nein";
    case "list":
      return "eine Liste";
    default:
      return "Text";
  }
}
export const describeTypeFirst = (type: Type) => {
  const text = describeType(type);
  return text[0]!.toUpperCase() + text.slice(1);
};
