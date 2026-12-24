import { isCalendarDate } from "@/lib/fields/value";
import type { NumberFormat } from "./fields";

/**
 * What a text stands for in a cell, for the clipboard and for CSV files. What could mean two things
 * is refused, never guessed. Without database access.
 */

/** A sign of a currency or "%" at one of the ends. */
const UNIT = /^(\p{Sc}|[A-Z]{3})\s*|\s*(\p{Sc}|[A-Z]{3}|%)$/u;
/** With points between the thousands, or with commas where a point stands before the decimals. */
const GROUPED = {
  ",": /^[+-]?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/,
  ".": /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/,
};
const PLAIN = {
  ",": /^[+-]?\d+([.,]\d+)?(e[+-]?\d+)?$/i,
  ".": /^[+-]?\d+(\.\d+)?(e[+-]?\d+)?$/i,
};

const signs = new Map<string, string | undefined>();
function signOf(currency: string): string | undefined {
  if (!signs.has(currency)) {
    const parts = new Intl.NumberFormat("de-DE", {
      style: "currency",
      currency,
    }).formatToParts(0);
    signs.set(currency, parts.find(({ type }) => type === "currency")?.value);
  }
  return signs.get(currency);
}

function takesUnit(unit: string, format: NumberFormat | null): boolean {
  if (format?.kind === "percent") return unit === "%";
  if (format?.kind !== "currency") return unit !== "%";
  return unit === format.currency || unit === signOf(format.currency);
}

/** The digits of a number, and the sign of a currency, its code or "%" beside them. */
export function splitUnit(raw: string): {
  digits: string;
  unit: string | undefined;
} {
  const text = raw.trim().replace("\u2212", "-");
  const [whole = "", before, behind] = UNIT.exec(text) ?? [];
  return { digits: text.replace(whole, ""), unit: before ?? behind };
}

export function readNumber(
  raw: string,
  format: NumberFormat | null,
  decimal: "," | "." = ",",
): number | null {
  const { digits, unit } = splitUnit(raw);
  if (unit !== undefined && !takesUnit(unit, format)) return null;
  const number = GROUPED[decimal].test(digits)
    ? Number(
        digits.replaceAll(decimal === "," ? "." : ",", "").replace(",", "."),
      )
    : PLAIN[decimal].test(digits)
      ? Number(digits.replace(",", "."))
      : NaN;
  return Number.isFinite(number) ? number : null;
}

/** How days with slashes are written. Without it they are refused. */
export const SLASH_DATES = ["dd/mm/yyyy", "mm/dd/yyyy"] as const;
export type SlashDates = (typeof SLASH_DATES)[number];

/** YYYY-MM-DD, also from 31.12.2026. */
export function readDate(text: string, slashes?: SlashDates): string | null {
  const [, first, sign, second, year] =
    /^(\d{1,2})([./])(\d{1,2})\2(\d{4})$/.exec(text) ?? [];
  if (sign === "/" && !slashes) return null;
  const [day, month] =
    sign === "/" && slashes === "mm/dd/yyyy"
      ? [second, first]
      : [first, second];
  const date = year
    ? `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`
    : text;
  return isCalendarDate(date) ? date : null;
}

const YES = ["ja", "wahr", "true", "x"];
const NO = ["nein", "falsch", "false"];

export function readYesNo(text: string): boolean | null {
  const word = text.toLowerCase();
  if (YES.includes(word)) return true;
  return NO.includes(word) ? false : null;
}
