import type { BaseEntry, BasePerson } from "@/lib/bases";
import { readDate, readNumber, readYesNo } from "@/lib/bases/cell-text";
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

/** Names that differ only in this count as the same unless one is exact. */
export const plainName = (name: string) => name.toLocaleLowerCase("de");

type Named = { id: string; name: string };
/** The ids that a name can stand for. */
function idsOf(choices: Named[], name: string): string[] {
  const exact = choices.filter((one) => one.name === name);
  const low = plainName(name);
  const found =
    exact.length > 0
      ? exact
      : choices.filter((one) => plainName(one.name) === low);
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
      const answer = readYesNo(text);
      return answer === null
        ? { reason: "Möglich sind Ja und Nein." }
        : { texts: [String(answer)] };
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
  const as = field.type === "formula" ? field.reads : field;
  if (as?.type !== "number" || typeof value !== "number") return shown;
  // Shown it can be rounded.
  return readNumber(shown, as.format) === value
    ? shown
    : String(value).replace(".", ",");
}
