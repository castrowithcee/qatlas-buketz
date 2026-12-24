import { Decimal } from "decimal.js";
import { DateValue, dateToString, parseDate } from "./dates";
import { fail, Limit } from "./errors";
import { MAX_LIST_LENGTH, MAX_TEXT_LENGTH } from "./limits";
import type { ScalarType, Type } from "./types";

/**
 * Something the one who calculates may not see. It ends every evaluation that uses it, so no
 * function can tell, replace or skip it.
 */
export const UNAVAILABLE: unique symbol = Symbol("unavailable");

/** An entry, or a task, project or page, that a field links to. */
export type FormulaEntry = { id: string; name: string | null };

/**
 * What a reader tells about a field: a number, a text, true or false, a day as YYYY-MM-DD, a moment
 * as ISO 8601, of options and accounts their names, of links entries. An error is that of another
 * formula, as a German sentence.
 */
export type FormulaInput =
  | string
  | number
  | boolean
  | null
  | FormulaEntry
  | typeof UNAVAILABLE
  | { error: string }
  | readonly FormulaInput[];

/** A result as it can be stored: dates as text, entries as their names, null when it is empty. */
export type FormulaOutput =
  string | number | boolean | (string | number | boolean)[] | null;

/** Rounds half away from zero. */
const Numbers = Decimal.clone({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
  maxE: 1000,
  minE: -1000,
  toExpPos: 21,
  toExpNeg: -7,
  modulo: Decimal.ROUND_DOWN,
  crypto: false,
});

export type Scalar = string | Decimal | boolean | DateValue | EntryValue;
/** Lists hold nothing blank. */
export type Value = Scalar | Scalar[] | null;

export class EntryValue {
  constructor(
    readonly id: string,
    readonly name: string | null,
  ) {}
}

export const decimal = (value: number | string | Decimal): Decimal =>
  new Numbers(value);
export const ZERO = decimal(0);

/** Refuses what a number of JavaScript cannot hold. */
export function inRange(value: Decimal): Decimal {
  if (!value.isFinite() || (value.e > 307 && !Number.isFinite(+value))) {
    fail("number_range", "Das Ergebnis ist zu groß für eine Zahl");
  }
  return value;
}

/** Twice what a stored number may be off, relative to its size. */
const NOISE = decimal("4e-16");

/** Numbers that only differ by the rounding of 1/3 and the like are equal. */
export function compareNumbers(a: Decimal, b: Decimal): number {
  const order = a.comparedTo(b);
  if (order === 0 || (a.isInteger() && b.isInteger())) return order;
  const larger = Numbers.max(a.abs(), b.abs());
  return a.minus(b).abs().lte(larger.times(NOISE)) ? 0 : order;
}

/** Commercially, also to tens and hundreds with negative places. 0.4999… from 1/3 counts as 0.5. */
export function round(value: Decimal, places: number): Decimal {
  if (places < 0) {
    const unit = decimal(10).pow(-places);
    return round(value.div(unit), 0).times(unit);
  }
  return value.isInteger()
    ? value
    : value.plus(value.times("1e-16")).toDecimalPlaces(places);
}

/**
 * Putting many combining marks in a row in order takes time with their number squared. Longer rows
 * than any script needs are cut with a sign that nobody sees, as Unicode advises (UAX 15). Only for
 * texts that are compared.
 */
const cutMarks = (text: string) =>
  text.length <= 100 ? text : text.replace(/\p{M}{30}/gu, "$&\u034f");

export const fold = (text: string) =>
  cutMarks(text).normalize("NFC").toLowerCase();

const sortKey = (text: string) =>
  cutMarks(text)
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss");

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Umlauts next to their letter. 0 for texts that are equal but for the case. */
export const compareTexts = (a: string, b: string) =>
  order(sortKey(a), sortKey(b)) || order(fold(a), fold(b));

export const isBlank = (value: Value) =>
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

/** As a condition. */
export const isTrue = (value: Value): boolean =>
  value instanceof Decimal
    ? !value.isZero()
    : typeof value === "boolean"
      ? value
      : !isBlank(value);

export type ValueKind = "text" | "number" | "date" | "boolean" | "list";

export function kindOf(value: Value): ValueKind | null {
  if (value === null) return null;
  if (Array.isArray(value)) return "list";
  if (value instanceof Decimal) return "number";
  if (value instanceof DateValue) return "date";
  return typeof value === "boolean" ? "boolean" : "text";
}

/** Turns what a reader tells into a value of the type, and ends what may not be seen. */
export function fromInput(input: FormulaInput, type: Type): Value {
  if (input === UNAVAILABLE) throw UNAVAILABLE;
  if (Array.isArray(input)) {
    if (holdsUnavailable(input)) throw UNAVAILABLE;
    if (type.kind !== "list" && type.kind !== "unknown") {
      return input.length === 0 ? null : fromInput(input[0], type);
    }
    const of = type.kind === "list" ? type.of : type;
    const items = input.flatMap((item: FormulaInput) => {
      const value = fromInput(item, Array.isArray(item) ? type : of);
      return isBlank(value) ? [] : (value as Scalar | Scalar[]);
    });
    if (items.length > MAX_LIST_LENGTH) throw tooLong();
    return items;
  }
  if (input === null) return null;
  if (type.kind === "list") return fromInput([input], type);
  if (typeof input === "object" && "error" in input) {
    fail("field_error", (input as { error: string }).error);
  }
  const value = fromScalar(input as FormulaEntry | string, type);
  if (value === undefined) {
    fail("invalid_value", "Der Wert passt nicht zum Typ des Felds");
  }
  return value;
}

const holdsUnavailable = (input: readonly FormulaInput[]): boolean =>
  input.some(
    (item) =>
      item === UNAVAILABLE || (Array.isArray(item) && holdsUnavailable(item)),
  );

function fromScalar(
  input: string | number | boolean | FormulaEntry,
  type: ScalarType,
): Value | undefined {
  const { kind } = type;
  const any = kind === "unknown" || kind === "blank";
  if (typeof input === "number") {
    if (!any && kind !== "number") return undefined;
    return Number.isFinite(input) ? decimal(input) : undefined;
  }
  if (typeof input === "boolean") {
    return any || kind === "boolean" ? input : undefined;
  }
  if (typeof input === "object") {
    return any || kind === "entry"
      ? new EntryValue(input.id, input.name)
      : undefined;
  }
  if (kind === "date") return parseDate(input, type.time) ?? undefined;
  if (!any && kind !== "text") return undefined;
  if (input.length > MAX_TEXT_LENGTH) throw tooLong();
  return input;
}

export const tooLong = () =>
  new Limit("Die Formel ergibt zu viel Text oder eine zu lange Liste");

export function toOutput(value: Value): FormulaOutput {
  if (Array.isArray(value)) {
    const items = value.flatMap((item) => {
      const output = toOutput(item) as string | number | boolean | null;
      return output === null ? [] : [output];
    });
    return items.length === 0 ? null : items;
  }
  if (value instanceof Decimal) return +value || 0; // -0 becomes 0
  if (value instanceof DateValue) return dateToString(value);
  const plain = value instanceof EntryValue ? value.name : value;
  return typeof plain === "string" && plain.trim() === "" ? null : plain;
}
