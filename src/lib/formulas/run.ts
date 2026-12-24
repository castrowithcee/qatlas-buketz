import { Decimal } from "decimal.js";
import type { RE2JS } from "re2js";
import { toMoment, type DateValue } from "./dates";
import { Fault, Limit } from "./errors";
import {
  CLOCK_STEPS,
  ITEMS_PER_STEP,
  MAX_LIST_LENGTH,
  MAX_STEPS,
  MAX_TEXT_LENGTH,
  MAX_ZONES,
  TEXT_PER_STEP,
  ZONE_STEPS,
} from "./limits";
import { scalarToText } from "./text";
import { itemType, type Type } from "./types";
import {
  compareNumbers,
  compareTexts,
  decimal,
  EntryValue,
  fold,
  isBlank,
  kindOf,
  tooLong,
  type Scalar,
  type Value,
} from "./values";

/** The binary digits of a whole number, for work that halves it. The same in every browser. */
export const bitsOf = (count: number) => count.toString(2).length;

/** What functions may use while a formula is calculated, and what it has cost so far. */
export class Run {
  private steps = 0;
  /** The patterns that were paid for. */
  readonly patterns = new Map<string, RE2JS>();
  private readonly zones = new Set<string>();

  constructor(
    /** Milliseconds since 1970. */
    readonly now: number,
    private readonly zone: string,
  ) {}

  /** To be asked for every conversion, because the clock of a zone takes longer than other steps. */
  get timeZone(): string {
    this.spend(CLOCK_STEPS);
    return this.zone;
  }

  /** To be called before the work is done. */
  spend(steps: number) {
    this.steps += steps;
    if (!(this.steps <= MAX_STEPS)) {
      throw new Limit("Die Formel braucht zu viele Rechenschritte");
    }
  }

  /** Before a text of this length is made, or before so much is added to it. */
  reserveText(length: number, added = length) {
    if (!(length <= MAX_TEXT_LENGTH)) throw tooLong();
    this.spend(added / TEXT_PER_STEP);
  }

  /** Before all texts of a list are looked at, which can be the same long one many times. */
  spendTexts(items: Scalar[]) {
    let length = 0;
    for (const item of items) length += nameOf(item)?.length ?? 0;
    this.spend(length / TEXT_PER_STEP);
  }

  /** Before something is calculated in a zone that the formula names. */
  spendZone(timeZone: string) {
    if (this.zones.has(timeZone)) return;
    if (this.zones.size >= MAX_ZONES) {
      throw new Limit("Die Formel verwendet zu viele Zeitzonen");
    }
    this.spend(ZONE_STEPS);
    this.zones.add(timeZone);
  }

  /** Before a list of this length is made. */
  reserveList(length: number) {
    if (!(length <= MAX_LIST_LENGTH)) throw tooLong();
  }

  /** Calculates something in the place of an error. Neither a limit nor something hidden is one. */
  attempt<T>(value: () => T, instead: (fault: Fault) => T): T {
    try {
      return value();
    } catch (error) {
      if (!(error instanceof Fault) || error instanceof Limit) throw error;
      return instead(error);
    }
  }

  /** As it is shown in German. */
  text(value: Value, type: Type): string {
    if (value === null) return "";
    if (Array.isArray(value)) {
      const of = itemType(type);
      return this.join(
        value.map((item) => this.text(item, of)),
        ", ",
      );
    }
    this.spend(1);
    return scalarToText(value, itemType(type), () => this.timeZone);
  }

  /** Leaves out what is empty. */
  join(texts: string[], separator: string): string {
    const parts = texts.filter((text) => text !== "");
    this.spend(texts.length / ITEMS_PER_STEP);
    this.reserveText(
      parts.reduce((length, part) => length + part.length, 0) +
        separator.length * Math.max(0, parts.length - 1),
    );
    return parts.join(separator);
  }

  /** The rule of the = sign. Blank is equal to 0, to the empty text and to No. */
  equal(left: Value, right: Value): boolean {
    if (isBlank(left) && isBlank(right)) return true;
    const kind = kindOf(left) ?? kindOf(right);
    if (left instanceof EntryValue && right instanceof EntryValue) {
      return left.id === right.id;
    }
    // A list is only ever compared with nothing.
    if (Array.isArray(left) || Array.isArray(right)) return false;
    if (kind === "boolean") return (left ?? false) === (right ?? false);
    if (kind === "date" && (left === null || right === null)) return false;
    if (kind === "text") {
      const [a, b] = [nameOf(left), nameOf(right)];
      if (a !== undefined && b !== undefined) {
        this.spend((a.length + b.length) / TEXT_PER_STEP);
        return a === b || fold(a) === fold(b);
      }
    }
    return this.compare(left, right) === 0;
  }

  /** Below 0 when the first one is smaller. Null when one of them is a missing date. */
  compare(left: Value, right: Value): number | null {
    const kind = kindOf(left) ?? kindOf(right);
    if (kind === "number") {
      const [a, b] = [left ?? decimal(0), right ?? decimal(0)];
      if (a instanceof Decimal && b instanceof Decimal) {
        return compareNumbers(a, b);
      }
    }
    if (kind === "text") {
      const [a, b] = [nameOf(left), nameOf(right)];
      if (a !== undefined && b !== undefined) {
        // Their order takes longer than whether they are equal.
        this.spend((2 * (a.length + b.length)) / TEXT_PER_STEP);
        return a === b ? 0 : compareTexts(a, b);
      }
    }
    if (kind === "date") {
      if (left === null || right === null) return null;
      const [a, b] = [left, right] as DateValue[];
      if (kindOf(right) === "date") return this.compareDates(a!, b!);
    }
    if (kind === null) return 0;
    throw new Fault(
      "type_mismatch",
      "Diese Werte lassen sich nicht vergleichen",
    );
  }

  /** Between a day and a moment the first moment of the day counts. */
  private compareDates(a: DateValue, b: DateValue): number {
    return a.time === b.time
      ? a.at - b.at
      : toMoment(a, this.timeZone).at - toMoment(b, this.timeZone).at;
  }
}

function nameOf(value: Value): string | undefined {
  if (value === null) return "";
  if (value instanceof EntryValue) return value.name ?? "";
  return typeof value === "string" ? value : undefined;
}
