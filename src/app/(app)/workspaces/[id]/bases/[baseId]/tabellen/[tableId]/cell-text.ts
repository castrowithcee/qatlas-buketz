import type { BaseEntry, BasePerson, NumberFormat } from "@/lib/bases";
import { isCalendarDate } from "@/lib/fields/value";
import { fieldText, textsOf } from "./entry-text";
import type { EntryField } from "./types";

/**
 * Values as text for the clipboard, in both directions: what is copied reads as in the table and
 * gives the same value again. What could mean two things is refused, never guessed.
 */

/** `texts` as an input would hold them, none for the empty value. */
export type ReadCell =
  { texts: string[]; reason?: undefined } | { reason: string };

export const REQUIRED = "Dieses Feld ist Pflicht und darf nicht leer sein.";
const AMBIGUOUS = "Das passt auf mehrere Namen.";
const NO_NUMBER = "Das ist keine Zahl.";
const NO_DATE =
  "Das ist kein Datum. Möglich sind etwa 31.12.2026 und 2026-12-31.";

/** A sign of a currency or "%" at one of the ends. */
const UNIT = /^(\p{Sc}|[A-Z]{3})\s*|\s*(\p{Sc}|[A-Z]{3}|%)$/u;
/** With points between the thousands. */
const GROUPED = /^[+-]?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/;
const PLAIN = /^[+-]?\d+([.,]\d+)?(e[+-]?\d+)?$/i;

const signOf = (currency: string) =>
  new Intl.NumberFormat("de-DE", { style: "currency", currency })
    .formatToParts(0)
    .find(({ type }) => type === "currency")?.value;

function takesUnit(unit: string, format: NumberFormat | null): boolean {
  if (format?.kind === "percent") return unit === "%";
  if (format?.kind !== "currency") return unit !== "%";
  return unit === format.currency || unit === signOf(format.currency);
}

function readNumber(raw: string, format: NumberFormat | null): number | null {
  const text = raw.trim().replace("\u2212", "-");
  const [whole = "", before, behind] = UNIT.exec(text) ?? [];
  const unit = before ?? behind;
  if (unit !== undefined && !takesUnit(unit, format)) return null;
  const digits = text.replace(whole, "");
  const number = GROUPED.test(digits)
    ? Number(digits.replaceAll(".", "").replace(",", "."))
    : PLAIN.test(digits)
      ? Number(digits.replace(",", "."))
      : NaN;
  return Number.isFinite(number) ? number : null;
}

function readDate(text: string): string | null {
  const [, day, month, year] =
    /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text) ?? [];
  const date = year
    ? `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`
    : text;
  return isCalendarDate(date) ? date : null;
}

const YES = ["ja", "wahr", "true", "x"];
const NO = ["nein", "falsch", "false"];

type Named = { id: string; name: string };
/** The ids that a name can stand for. */
function idsOf(choices: Named[], name: string): string[] {
  const exact = choices.filter((one) => one.name === name);
  const low = name.toLocaleLowerCase("de");
  const found =
    exact.length > 0
      ? exact
      : choices.filter((one) => one.name.toLocaleLowerCase("de") === low);
  return found.map(({ id }) => id);
}

/** Several names with commas between them. Names can have some themselves, so all ways are tried. */
function readNames(choices: Named[], text: string, unknown: string): ReadCell {
  const parts = text.split(",");
  const most = Math.max(
    1,
    ...choices.map(({ name }) => name.split(",").length),
  );
  /** For the first parts up to each: the ways to read them, of which two are already too many. */
  const ways: string[][][] = [[[]]];
  for (let end = 1; end <= parts.length; end++) {
    const found: string[][] = [];
    for (let size = 1; size <= Math.min(most, end); size++) {
      const before = ways[end - size]!;
      if (before.length === 0) continue;
      const ids = idsOf(
        choices,
        parts
          .slice(end - size, end)
          .join(",")
          .trim(),
      );
      for (const id of ids) {
        for (const way of before) found.push([...way, id]);
      }
    }
    ways.push(found.slice(0, 2));
    // Nothing that follows could be read any more.
    if (ways.slice(-most).every((all) => all.length === 0)) break;
  }
  const last = ways.length > parts.length ? ways.at(-1)! : [];
  if (last.length > 1) return { reason: AMBIGUOUS };
  return last[0] ? { texts: [...new Set(last[0])] } : { reason: unknown };
}

/** What a text of the clipboard stands for in a field. The server checks the value once more. */
export function readCell(
  { type, format, options }: EntryField,
  raw: string,
  people: BasePerson[],
  /** What the entry holds now, which can be something that is not offered any more. */
  current: string[] = [],
): ReadCell {
  const text = raw.trim();
  if (text === "") return { texts: [] };
  switch (type) {
    case "number": {
      const number = readNumber(text, format);
      return number === null
        ? { reason: NO_NUMBER }
        : { texts: [String(number)] };
    }
    case "date": {
      const date = readDate(text);
      return date ? { texts: [date] } : { reason: NO_DATE };
    }
    case "checkbox": {
      const word = text.toLowerCase();
      if (YES.includes(word)) return { texts: ["true"] };
      return NO.includes(word)
        ? { texts: ["false"] }
        : { reason: "Möglich sind Ja und Nein." };
    }
    case "single_select":
    case "person": {
      const isPerson = type === "person";
      const choices = isPerson
        ? people.filter(({ id, member }) => member || current.includes(id))
        : options.filter(({ id, active }) => active || current.includes(id));
      const ids = idsOf(choices, text);
      if (ids.length > 1) return { reason: AMBIGUOUS };
      return ids[0]
        ? { texts: [ids[0]] }
        : {
            reason: isPerson
              ? "Eine Person mit diesem Namen gibt es hier nicht."
              : "Diese Option gibt es nicht.",
          };
    }
    case "multi_select":
      return readNames(
        options.filter(({ id, active }) => active || current.includes(id)),
        text,
        "Eine dieser Optionen gibt es nicht.",
      );
    case "url":
    case "email":
      return { texts: [text] };
  }
  return { texts: textsOf(raw) };
}

/** The value of a field as it is copied. */
export function copyCell(
  entry: BaseEntry,
  field: EntryField,
  people: BasePerson[],
): string {
  const shown = fieldText(entry, field, people);
  const value = entry.values[field.id];
  if (field.type !== "number" || typeof value !== "number") return shown;
  // Shown it can be rounded.
  return readNumber(shown, field.format) === value
    ? shown
    : String(value).replace(".", ",");
}
