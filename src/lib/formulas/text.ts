import { Decimal } from "decimal.js";
import { DateValue, partsOf } from "./dates";
import type { Format, ScalarType } from "./types";
import { decimal, EntryValue, round, type Scalar } from "./values";

/**
 * Values as text, the way they are shown in German. Not with Intl, whose texts differ between
 * browser and server.
 */

const NBSP = "\u00a0";
const SYMBOLS: Partial<Record<string, string>> = {
  EUR: "€",
  USD: "$",
  GBP: "£",
  JPY: "¥",
};
const DECIMALS = new Map(
  Object.entries({
    0: "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF",
    3: "BHD IQD JOD KWD LYD OMR TND",
  }).flatMap(([places, currencies]) =>
    currencies.split(" ").map((currency) => [currency, +places]),
  ),
);

export function scalarToText(
  value: Scalar,
  type: ScalarType,
  timeZone: () => string,
): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "Ja" : "Nein";
  if (value instanceof Decimal) {
    return numberToText(
      value,
      type.kind === "number" ? type.format : { kind: "plain" },
    );
  }
  if (value instanceof DateValue) return dateToText(value, timeZone);
  return value instanceof EntryValue ? (value.name ?? "") : "";
}

/** With thousands separators and so many decimal places, negative places round to tens. */
export function groupedToText(value: Decimal, places: number): string {
  const rounded = round(value, places);
  const [whole, cents] = rounded.abs().toFixed(Math.max(0, places)).split(".");
  const sign = rounded.isNegative() && !rounded.isZero() ? "-" : "";
  let grouped = whole!.slice(0, whole!.length % 3 || 3);
  for (let at = grouped.length; at < whole!.length; at += 3) {
    grouped += `.${whole!.slice(at, at + 3)}`;
  }
  return `${sign}${grouped}${cents ? `,${cents}` : ""}`;
}

/** Without thousands separators, except for money, so that years stay what they are. */
function numberToText(value: Decimal, format: Format): string {
  if (format.kind === "currency") {
    const { currency } = format;
    const places = DECIMALS.get(currency) ?? 2;
    return `${groupedToText(value, places)}${NBSP}${SYMBOLS[currency] ?? currency}`;
  }
  if (format.kind === "percent") {
    return `${plain(round(value.times(100), 2))}${NBSP}%`;
  }
  return plain(value);
}

/** With the digits that a stored number has. */
const plain = (value: Decimal) =>
  decimal(+value || 0)
    .toString()
    .replace(".", ",");

function dateToText(date: DateValue, timeZone: () => string): string {
  const parts = partsOf(date, date.time ? timeZone() : "UTC");
  const two = (part: number) => String(part).padStart(2, "0");
  const day = `${two(parts.day)}.${two(parts.month)}.${String(parts.year).padStart(4, "0")}`;
  return date.time ? `${day}, ${two(parts.hour)}:${two(parts.minute)}` : day;
}
