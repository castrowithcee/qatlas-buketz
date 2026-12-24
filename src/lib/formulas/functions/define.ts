import type { Decimal } from "decimal.js";
import { parseUnit, UNIT_HINT, type DateValue, type Unit } from "../dates";
import { Fault } from "../errors";
import { TEXT_PER_STEP } from "../limits";
import type { Run } from "../run";
import { itemType, type Type } from "../types";
import { isBlank, isTrue, ZERO, type Scalar, type Value } from "../values";

/**
 * How a function is told to the checker, the evaluation and the editor, in one entry. Its arguments
 * are read and checked by their parameters, so that only the calculation is left to it.
 */

export type FunctionGroup =
  "Logik" | "Text" | "Zahl" | "Datum" | "Listen" | "Variablen";

export type FormulaExample = {
  formula: string;
  /** The result as text, for the entry in example.ts. */
  result: string;
};

/** What the editor shows of a function. */
export type FormulaFunction = {
  name: string;
  group: FunctionGroup;
  /** As in "IF(bedingung, dann, sonst)". */
  syntax: string;
  /** One sentence. */
  description: string;
  examples: FormulaExample[];
  /** Further words to find it by. */
  keywords: string[];
};

/** What a function can ask about its call while it is checked. */
export type Call = {
  types: Type[];
  /** The value of an argument that is always the same, undefined for every other. */
  constant(argument: number): Value | undefined;
  /** One type for the values of these arguments, an error when they do not go together. */
  merge(args: number[], items?: boolean): Type;
  /** An error when the two cannot be equal. */
  compare(left: number, right: number): void;
};

export type Param<T> = {
  /** As in "Hier wird eine Zahl gebraucht". */
  needs: string;
  accepts(type: Type): boolean;
  read(value: Value, run: Run, type: Type): T;
  /** What is wrong with an argument that is always the same, found while checking. */
  problem?(value: Value, run: Run): string | null;
  /** The call is blank when this argument is. */
  blank?: boolean;
  /** Writes its argument as text, which needs the time zone for a moment. */
  writes?: boolean;
  mode?: "lazy" | "each";
  optional?: boolean;
  /** Takes all further arguments, at least this many. Only for the last one. */
  many?: number;
};
type Read<P extends readonly Param<unknown>[]> = {
  [K in keyof P]: P[K] extends Param<infer T> ? T : never;
};

export type FunctionDefinition = Omit<FormulaFunction, "examples"> & {
  /** Formula and result. */
  examples: [formula: string, result: string][];
  params: readonly Param<unknown>[];
  result: Type | ((call: Call) => Type);
  usesNow?: boolean;
  usesTimeZone?: boolean | ((call: Call) => boolean);
  run(run: Run, ...args: unknown[]): Value;
};

export const define = <const P extends readonly Param<unknown>[]>(
  definition: Omit<FunctionDefinition, "params" | "run"> & {
    params: P;
    run(run: Run, ...args: Read<P>): Value;
  },
) => definition as unknown as FunctionDefinition;

/** Left out it is undefined. */
export const optional = <T>(param: Param<T>): Param<T | undefined> => ({
  ...param,
  optional: true,
});
export const many = <T>(param: Param<T>, atLeast = 1) =>
  ({ ...param, many: atLeast }) as unknown as Param<T[]>;
/** Only calculated when the function asks for it. */
export const lazy = <T>(param: Param<T>) =>
  ({ ...param, mode: "lazy" }) as unknown as Param<() => T>;
/** Calculated for the items of the list in the first argument, which it sees as current. */
export const each = <T>(param: Param<T>) =>
  ({ ...param, mode: "each" }) as unknown as Param<
    (item: Scalar, index: number) => T
  >;

const isOneOf =
  (...kinds: Type["kind"][]) =>
  ({ kind }: Type) =>
    kind === "blank" || kind === "unknown" || kinds.includes(kind);
const itemsAreOneOf = (...kinds: Type["kind"][]) => {
  const fits = isOneOf(...kinds);
  return (type: Type) => fits(itemType(type));
};
/** Only something hidden gets here with another type, and that ends before. */
const wrongType = () =>
  new Fault("type_mismatch", "Dieser Wert passt hier nicht");

const itemsOf = (value: Value): Scalar[] =>
  Array.isArray(value) ? value : isBlank(value) ? [] : [value as Scalar];

export const anything: Param<Value> = {
  needs: "ein Wert",
  accepts: () => true,
  read: (value) => value,
};

/** Any value, read as Yes or No. */
export const condition: Param<boolean> = {
  needs: "eine Bedingung",
  accepts: () => true,
  read: isTrue,
};

/** Any value, written as text. Blank is the empty text. */
export const text: Param<string> = {
  needs: "Text",
  accepts: () => true,
  writes: true,
  // Whatever a function does with a text, it takes time with its length.
  read(value, run, type) {
    const read = run.text(value, type);
    run.spend(read.length / TEXT_PER_STEP);
    return read;
  },
};

/** Blank is 0. */
export const number: Param<Decimal> = {
  needs: "eine Zahl",
  accepts: isOneOf("number"),
  read(value) {
    if (value === null) return ZERO;
    if (typeof value === "object" && "isInteger" in value) return value;
    throw wrongType();
  },
};

/** The part before the point, as a number of JavaScript. */
export const integer: Param<number> = {
  ...number,
  read: (value, run, type) =>
    number.read(value, run, type).trunc().toNumber() || 0,
};

/** Without a date there is no result. */
export const date: Param<DateValue> = {
  needs: "ein Datum",
  accepts: isOneOf("date"),
  blank: true,
  read(value) {
    if (value !== null && typeof value === "object" && "time" in value) {
      return value;
    }
    throw wrongType();
  },
};

export const unit: Param<Unit> = {
  needs: "eine Einheit",
  accepts: isOneOf("text"),
  problem: (value) =>
    typeof value === "string" && parseUnit(value)
      ? null
      : `Diese Einheit gibt es nicht. ${UNIT_HINT}`,
  read(value) {
    const read = typeof value === "string" ? parseUnit(value) : null;
    if (read) return read;
    throw new Fault(
      "invalid_argument",
      `Diese Einheit gibt es nicht. ${UNIT_HINT}`,
    );
  },
};

/** A single value is a list of one, blank an empty list. */
export const list: Param<Scalar[]> = {
  needs: "eine Liste",
  accepts: () => true,
  read: itemsOf,
};

/** A list whose items are written as text. */
export const texts: Param<string[]> = {
  ...list,
  writes: true,
  read: (value, run, type) =>
    itemsOf(value).map((item) => run.text(item, itemType(type))),
};

/** A number or a list of them, without the blank ones. */
export const numbers: Param<Decimal[]> = {
  needs: "eine Zahl",
  accepts: itemsAreOneOf("number"),
  read: (value, run, type) =>
    itemsOf(value).map((item) => number.read(item, run, type)),
};

/** Numbers or dates or lists of them, without the blank ones. */
export const ordered: Param<Scalar[]> = {
  needs: "eine Zahl oder ein Datum",
  accepts: itemsAreOneOf("number", "date"),
  read: itemsOf,
};
