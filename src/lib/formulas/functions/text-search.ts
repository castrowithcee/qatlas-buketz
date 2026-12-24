import { REPEATED_SEARCH_SHARE, TEXT_PER_STEP } from "../limits";
import { pattern } from "../patterns";
import {
  countSigns,
  lowerInPlace,
  occurrences,
  offsetOfSign,
  signsOf,
} from "../strings";
import { listOf, NUMBER, TEXT } from "../types";
import { decimal } from "../values";
import { define, integer, optional, text } from "./define";
import { atLeast } from "./text-more";

const finder = (
  name: "FIND" | "SEARCH",
  description: string,
  search: string,
  found: string,
  keywords: string[],
) =>
  define({
    name,
    group: "Text",
    syntax: `${name}(suche, text, ab)`,
    description,
    examples: [
      [`${name}("${search}", {Name})`, found],
      [`${name}("x", {Name})`, name === "FIND" ? "0" : ""],
    ],
    keywords,
    params: [text, text, optional(integer)],
    result: NUMBER,
    run(_, part, value, from = 1) {
      atLeast(from, 1, 2);
      const fold = name === "SEARCH" ? lowerInPlace : (same: string) => same;
      const [needle, whole] = [fold(part), fold(value)];
      const start = offsetOfSign(whole, from - 1);
      const at =
        needle === ""
          ? from <= countSigns(whole) + 1
            ? start
            : undefined
          : occurrences(whole, needle, start, 1)[0];
      if (at !== undefined) return decimal(countSigns(whole.slice(0, at)) + 1);
      return name === "FIND" ? decimal(0) : null;
    },
  });

export const searchFunctions = [
  finder(
    "FIND",
    "Gibt die Stelle zurück, an der die Suche genau so im Text steht, sonst 0.",
    "M",
    "10",
    ["finden", "position", "stelle"],
  ),
  finder(
    "SEARCH",
    "Wie FIND, aber Groß- und Kleinschreibung ist egal und ohne Treffer bleibt es leer.",
    "m",
    "10",
    ["suchen", "position"],
  ),
  define({
    name: "REPLACE",
    group: "Text",
    syntax: "REPLACE(text, start, anzahl, neu)",
    description:
      "Ersetzt ab der Stelle start so viele Zeichen durch neuen Text.",
    examples: [['REPLACE({Name}, 10, 2, "M10")', "Schraube M10"]],
    keywords: ["ersetzen", "austauschen", "überschreiben"],
    params: [text, integer, integer, text],
    result: TEXT,
    run(run, value, start, count, replacement) {
      atLeast(start, 1, 1);
      atLeast(count, 0, 2);
      const from = offsetOfSign(value, start - 1);
      const to = from + offsetOfSign(value.slice(from), count);
      run.reserveText(value.length - (to - from) + replacement.length);
      return value.slice(0, from) + replacement + value.slice(to);
    },
  }),
  define({
    name: "SUBSTITUTE",
    group: "Text",
    syntax: "SUBSTITUTE(text, alt, neu, wievieltes)",
    description:
      "Ersetzt einen Teiltext überall oder nur beim genannten Vorkommen.",
    examples: [
      ['SUBSTITUTE("a-b-c", "-", "+")', "a+b+c"],
      ['SUBSTITUTE("a-b-c", "-", "+", 2)', "a-b+c"],
    ],
    keywords: ["wechseln", "ersetzen", "austauschen"],
    params: [text, text, text, optional(integer)],
    result: TEXT,
    run(run, value, old, replacement, which) {
      if (which !== undefined) atLeast(which, 1, 3);
      let found = occurrences(value, old);
      if (which !== undefined) found = found.slice(which - 1, which);
      run.reserveText(
        value.length + found.length * (replacement.length - old.length),
      );
      const parts: string[] = [];
      let end = 0;
      for (const at of found) {
        parts.push(value.slice(end, at), replacement);
        end = at + old.length;
      }
      parts.push(value.slice(end));
      return parts.join("");
    },
  }),
  define({
    name: "REPT",
    group: "Text",
    syntax: "REPT(text, anzahl)",
    description: "Wiederholt einen Text.",
    examples: [['REPT("★", 3)', "★★★"]],
    keywords: ["wiederholen", "vervielfachen"],
    params: [text, integer],
    result: TEXT,
    run(run, value, count) {
      atLeast(count, 0, 1);
      if (value === "") return "";
      run.reserveText(value.length * count);
      return value.repeat(count);
    },
  }),
  define({
    name: "SPLIT",
    group: "Text",
    syntax: "SPLIT(text, trenner)",
    description:
      "Teilt einen Text am Trennzeichen in eine Liste, leere Teile fallen weg.",
    examples: [['SPLIT("rot,grün,blau", ",")', "rot, grün, blau"]],
    keywords: ["teilen", "trennen", "aufteilen", "textteilen"],
    params: [text, text],
    result: listOf(TEXT),
    run(run, value, separator) {
      if (separator === "") {
        run.reserveList(countSigns(value));
        return signsOf(value);
      }
      const found = occurrences(value, separator);
      run.reserveList(found.length + 1);
      let end = 0;
      const parts = found.map((at) => {
        const part = value.slice(end, at);
        end = at + separator.length;
        return part;
      });
      parts.push(value.slice(end));
      return parts;
    },
  }),
  define({
    name: "REGEX_EXTRACT",
    group: "Text",
    syntax: "REGEX_EXTRACT(text, muster)",
    description:
      "Gibt den ersten Teil des Textes zurück, der zu einem regulären Ausdruck passt.",
    examples: [['REGEX_EXTRACT({Name}, "M\\d+")', "M8"]],
    keywords: ["muster", "regex", "auslesen", "herausziehen"],
    params: [text, pattern],
    result: TEXT,
    run(_, value, matching) {
      const matcher = matching(value.length).matcher(value);
      return matcher.find() ? matcher.group() : null;
    },
  }),
  define({
    name: "REGEX_REPLACE",
    group: "Text",
    syntax: "REGEX_REPLACE(text, muster, neu)",
    description:
      "Ersetzt alles, was zu einem regulären Ausdruck passt, wobei $1 für die erste Klammer steht.",
    examples: [
      ['REGEX_REPLACE({Name}, "M(\\d+)", "Größe $1")', "Schraube Größe 8"],
    ],
    keywords: ["muster", "regex", "ersetzen"],
    params: [text, pattern, text],
    result: TEXT,
    run(run, value, matching, replacement) {
      const matcher = matching(value.length).matcher(value);
      const template = replacement.split(/(\$\$|\$\d)/).filter(Boolean);
      const parts: string[] = [];
      let length = 0;
      let end = 0;
      const push = (part: string) => {
        length += part.length;
        run.reserveText(length);
        parts.push(part);
      };
      while (matcher.find()) {
        // Also for parts that add nothing to the length.
        run.spend(template.length / TEXT_PER_STEP);
        push(value.slice(end, matcher.start()));
        for (const piece of template) {
          const group = /^\$\d$/.test(piece) ? Number(piece[1]) : null;
          if (piece === "$$") push("$");
          else if (group !== null && group <= matcher.groupCount()) {
            push(matcher.group(group) ?? "");
          } else push(piece);
        }
        end = matcher.end();
        // The next search can look at all the rest again.
        matching((value.length - end) / REPEATED_SEARCH_SHARE);
      }
      push(value.slice(end));
      return parts.join("");
    },
  }),
];
