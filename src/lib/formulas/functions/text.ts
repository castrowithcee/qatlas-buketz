import { pattern } from "../patterns";
import { BOOLEAN, NUMBER, TEXT } from "../types";
import { decimal } from "../values";
import { define, many, text } from "./define";

export const textFunctions = [
  define({
    name: "CONCATENATE",
    group: "Text",
    syntax: "CONCATENATE(text, …)",
    description:
      "Hängt Texte und andere Werte aneinander, kürzer geht es mit &.",
    examples: [
      [
        'CONCATENATE({Name}, ": ", {Bestand}, " Stück")',
        "Schraube M8: 8 Stück",
      ],
    ],
    keywords: ["verketten", "verbinden", "zusammenfügen", "anhängen"],
    params: [many(text)],
    result: TEXT,
    run: (run, parts) => run.join(parts, ""),
  }),
  define({
    name: "UPPER",
    group: "Text",
    syntax: "UPPER(text)",
    description: "Schreibt alles in Großbuchstaben.",
    examples: [["UPPER({Name})", "SCHRAUBE M8"]],
    keywords: ["groß", "großbuchstaben", "versalien"],
    params: [text],
    result: TEXT,
    run: (_, value) => value.toUpperCase(),
  }),
  define({
    name: "LEN",
    group: "Text",
    syntax: "LEN(text)",
    description: "Zählt die Zeichen eines Textes.",
    examples: [
      ["LEN({Name})", "11"],
      ['LEN("Käse 🧀")', "6"],
    ],
    keywords: ["länge", "zeichen", "anzahl"],
    params: [text],
    result: NUMBER,
    run(_, value) {
      let count = 0;
      for (const sign of value) count += sign ? 1 : 0;
      return decimal(count);
    },
  }),
  define({
    name: "REGEX_MATCH",
    group: "Text",
    syntax: "REGEX_MATCH(text, muster)",
    description:
      "Ja, wenn der Text irgendwo zu einem regulären Ausdruck passt.",
    examples: [
      ['REGEX_MATCH({Name}, "M\\d+$")', "Ja"],
      ['REGEX_MATCH({Name}, "^M")', "Nein"],
    ],
    keywords: ["muster", "regulärer ausdruck", "regex", "enthält", "prüfen"],
    params: [text, pattern],
    result: BOOLEAN,
    run: (_, value, matching) => matching(value.length).matcher(value).find(),
  }),
];
