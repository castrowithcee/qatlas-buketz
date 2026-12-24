import { fail } from "../errors";
import { occurrences, signsOf } from "../strings";
import { groupedToText } from "../text";
import { BOOLEAN, NUMBER, TEXT } from "../types";
import { decimal, EntryValue, fold } from "../values";
import { anything, define, integer, number, optional, text } from "./define";

/** A number of signs or a position, which has a least value. */
export function atLeast(value: number, least: number, argument: number) {
  if (value >= least) return value;
  return fail(
    "invalid_argument",
    `Hier wird mindestens ${least} gebraucht`,
    argument,
  );
}

const GROUPED = /^[+-]?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/;
const COMMA = /^[+-]?\d+,\d+$/;
const POINT = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** A number as people write it in German or as formulas do, with a currency or percent sign. */
function readNumber(written: string) {
  const bare = written.replace(/[\s€$£¥]/g, "");
  const percent = bare.endsWith("%");
  const digits = percent ? bare.slice(0, -1) : bare;
  if (digits.length > 400) return null;
  const plain =
    GROUPED.test(digits) || COMMA.test(digits)
      ? digits.replace(/\./g, "").replace(",", ".")
      : POINT.test(digits)
        ? digits
        : null;
  if (plain === null) return null;
  return percent ? decimal(plain).div(100) : decimal(plain);
}

const UNRESERVED = /[A-Za-z0-9\-_.!~*'()]/;

const comparison = (
  name: "CONTAINS" | "STARTS_WITH" | "ENDS_WITH",
  description: string,
  result: string,
  search: string,
  keywords: string[],
  matches: (value: string, search: string) => boolean,
) =>
  define({
    name,
    group: "Text",
    syntax: `${name}(text, suche)`,
    description,
    examples: [[`${name}({Name}, "${search}")`, result]],
    keywords,
    params: [text, text],
    result: BOOLEAN,
    run: (_, value, part) => matches(fold(value), fold(part)),
  });

const sideOfText = (name: "LEFT" | "RIGHT", side: string, result: string) =>
  define({
    name,
    group: "Text",
    syntax: `${name}(text, anzahl)`,
    description: `Gibt so viele Zeichen vom ${side} eines Textes zurück.`,
    examples: [[`${name}({Name}, 4)`, result]],
    keywords: [side.toLowerCase(), name === "LEFT" ? "links" : "rechts"],
    params: [text, integer],
    result: TEXT,
    run(_, value, count) {
      atLeast(count, 0, 1);
      const signs = signsOf(value);
      const kept = Math.min(count, signs.length);
      return (
        name === "LEFT"
          ? signs.slice(0, kept)
          : signs.slice(signs.length - kept)
      ).join("");
    },
  });

export const moreTextFunctions = [
  define({
    name: "LOWER",
    group: "Text",
    syntax: "LOWER(text)",
    description: "Schreibt alles in Kleinbuchstaben.",
    examples: [["LOWER({Name})", "schraube m8"]],
    keywords: ["klein", "kleinbuchstaben"],
    params: [text],
    result: TEXT,
    run: (_, value) => value.toLowerCase(),
  }),
  define({
    name: "PROPER",
    group: "Text",
    syntax: "PROPER(text)",
    description: "Schreibt jedes Wort mit großem Anfangsbuchstaben.",
    examples: [['PROPER("jürgen VON ösen")', "Jürgen Von Ösen"]],
    keywords: ["groß2", "anfangsbuchstaben", "wörter"],
    params: [text],
    result: TEXT,
    run: (_, value) =>
      value.replace(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu, (word) => {
        const first = String.fromCodePoint(word.codePointAt(0)!);
        return first.toUpperCase() + word.slice(first.length).toLowerCase();
      }),
  }),
  define({
    name: "TRIM",
    group: "Text",
    syntax: "TRIM(text)",
    description: "Entfernt Leerzeichen am Anfang und am Ende.",
    examples: [['TRIM("  Lager  ")', "Lager"]],
    keywords: ["glätten", "leerzeichen", "kürzen"],
    params: [text],
    result: TEXT,
    run: (_, value) => value.trim(),
  }),
  sideOfText("LEFT", "Anfang", "Schr"),
  sideOfText("RIGHT", "Ende", "e M8"),
  define({
    name: "MID",
    group: "Text",
    syntax: "MID(text, start, anzahl)",
    description:
      "Gibt aus der Mitte eines Textes so viele Zeichen ab der Stelle start zurück.",
    examples: [["MID({Name}, 2, 3)", "chr"]],
    keywords: ["teil", "teiltext", "ausschnitt", "mitte"],
    params: [text, integer, integer],
    result: TEXT,
    run(_, value, start, count) {
      atLeast(start, 1, 1);
      atLeast(count, 0, 2);
      return signsOf(value)
        .slice(start - 1, start - 1 + count)
        .join("");
    },
  }),
  define({
    name: "EXACT",
    group: "Text",
    syntax: "EXACT(text, text)",
    description:
      "Ja, wenn zwei Texte genau gleich sind, auch in Groß- und Kleinschreibung.",
    examples: [['EXACT({Name}, "schraube m8")', "Nein"]],
    keywords: ["identisch", "gleich", "genau"],
    params: [text, text],
    result: BOOLEAN,
    run: (_, left, right) => left === right,
  }),
  define({
    name: "T",
    group: "Text",
    syntax: "T(wert)",
    description: "Gibt den Wert zurück, wenn er ein Text ist, sonst nichts.",
    examples: [["T({Name})", "Schraube M8"]],
    keywords: ["nur text"],
    params: [anything],
    result: TEXT,
    run: (_, value) =>
      typeof value === "string" || value instanceof EntryValue ? value : null,
  }),
  define({
    name: "VALUE",
    group: "Text",
    syntax: "VALUE(text)",
    description: "Liest eine Zahl aus einem Text wie 1.234,50 € oder 19 %.",
    examples: [['VALUE("1.234,50 €") + 1', "1235,5"]],
    keywords: ["wert", "zahl", "umwandeln"],
    params: [text],
    result: NUMBER,
    run(_, value) {
      if (value.trim() === "") return null;
      return (
        readNumber(value) ??
        fail("invalid_value", "Aus diesem Text lässt sich keine Zahl lesen")
      );
    },
  }),
  comparison(
    "CONTAINS",
    "Ja, wenn der Text die Suche enthält, ohne Unterschied von Groß- und Kleinschreibung.",
    "Ja",
    "schraube",
    ["enthält", "beinhaltet", "vorkommt"],
    // Both are folded, so that nothing but the letters counts.
    (value, part) => part === "" || occurrences(value, part, 0, 1).length > 0,
  ),
  comparison(
    "STARTS_WITH",
    "Ja, wenn der Text so anfängt.",
    "Ja",
    "Schr",
    ["beginnt mit", "anfang"],
    (value, part) => value.startsWith(part),
  ),
  comparison(
    "ENDS_WITH",
    "Ja, wenn der Text so endet.",
    "Ja",
    "M8",
    ["endet mit", "ende"],
    (value, part) => value.endsWith(part),
  ),
  define({
    name: "ENCODE_URL_COMPONENT",
    group: "Text",
    syntax: "ENCODE_URL_COMPONENT(text)",
    description: "Macht einen Text für eine Internetadresse tauglich.",
    examples: [["ENCODE_URL_COMPONENT({Name})", "Schraube%20M8"]],
    keywords: ["url", "link", "adresse", "kodieren", "urlencode"],
    params: [text],
    result: TEXT,
    run(run, value) {
      const whole = value.replace(/\p{Cs}/gu, "\ufffd");
      let length = 0;
      for (const sign of whole) {
        const code = sign.codePointAt(0)!;
        const bytes =
          code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        length += UNRESERVED.test(sign) ? 1 : bytes * 3;
      }
      run.reserveText(length);
      return encodeURIComponent(whole);
    },
  }),
  define({
    name: "FORMAT_NUMBER",
    group: "Text",
    syntax: "FORMAT_NUMBER(zahl, stellen)",
    description:
      "Schreibt eine Zahl mit Tausenderpunkten und so vielen Nachkommastellen.",
    examples: [["FORMAT_NUMBER(1234567.891, 2)", "1.234.567,89"]],
    keywords: ["zahlenformat", "tausenderpunkte", "text", "fest"],
    params: [number, optional(integer)],
    result: TEXT,
    run: (_, value, places = 0) =>
      groupedToText(value, Math.max(-400, Math.min(20, places))),
  }),
];
