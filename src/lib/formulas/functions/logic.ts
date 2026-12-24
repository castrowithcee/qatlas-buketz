import { anything, condition, define, lazy, many, optional } from "./define";
import { BOOLEAN } from "../types";
import { isBlank } from "../values";

const alternatives = (count: number, from: number, step: number) =>
  Array.from({ length: count }, (_, index) => index).filter(
    (index) => index >= from && (index - from) % step === 0,
  );

export const logicFunctions = [
  define({
    name: "IF",
    group: "Logik",
    syntax: "IF(bedingung, dann, sonst)",
    description:
      "Gibt den einen oder den anderen Wert zurück, je nachdem, ob die Bedingung zutrifft.",
    examples: [
      ['IF({Bestand} < 10, "Nachbestellen", "Genug da")', "Nachbestellen"],
      ["IF({Notiz}, 1, 2)", "2"],
    ],
    keywords: ["wenn", "falls", "bedingung", "dann", "sonst"],
    params: [condition, lazy(anything), optional(lazy(anything))],
    result: (call) => call.merge([1, 2]),
    run: (_, applies, then, otherwise) =>
      applies ? then() : (otherwise?.() ?? null),
  }),
  define({
    name: "SWITCH",
    group: "Logik",
    syntax: "SWITCH(wert, fall, ergebnis, …, sonst)",
    description:
      "Vergleicht einen Wert der Reihe nach mit Fällen und gibt das Ergebnis des ersten passenden zurück.",
    examples: [
      ['SWITCH({Lieferant.Region}, "Nord", 1, "Süd", 2, 0)', "1"],
      ['SWITCH({Bestand}, 0, "Leer", "Da")', "Da"],
    ],
    keywords: ["fall", "auswahl", "mehrere", "vergleichen", "wenn"],
    params: [anything, many(lazy(anything), 2)],
    result(call) {
      const count = call.types.length;
      for (const index of alternatives(count - 1, 1, 2)) call.compare(0, index);
      const results = alternatives(count, 2, 2);
      return call.merge(count % 2 === 0 ? [...results, count - 1] : results);
    },
    run(run, value, cases) {
      for (let index = 0; index + 1 < cases.length; index += 2) {
        if (run.equal(value, cases[index]!())) return cases[index + 1]!();
      }
      return cases.length % 2 === 1 ? cases.at(-1)!() : null;
    },
  }),
  define({
    name: "AND",
    group: "Logik",
    syntax: "AND(bedingung, …)",
    description: "Ja, wenn alle Bedingungen zutreffen.",
    examples: [["AND({Bestand} > 0, {Preis} < 15)", "Ja"]],
    keywords: ["und", "alle", "beide", "bedingung"],
    params: [many(lazy(condition))],
    result: BOOLEAN,
    run: (_, conditions) => conditions.every((applies) => applies()),
  }),
  define({
    name: "OR",
    group: "Logik",
    syntax: "OR(bedingung, …)",
    description: "Ja, wenn mindestens eine Bedingung zutrifft.",
    examples: [["OR({Bestand} = 0, {Preis} < 15)", "Ja"]],
    keywords: ["oder", "eine", "mindestens", "bedingung"],
    params: [many(lazy(condition))],
    result: BOOLEAN,
    run: (_, conditions) => conditions.some((applies) => applies()),
  }),
  define({
    name: "NOT",
    group: "Logik",
    syntax: "NOT(bedingung)",
    description: "Kehrt Ja und Nein um.",
    examples: [["NOT({Aktiv})", "Nein"]],
    keywords: ["nicht", "umkehren", "gegenteil", "kein"],
    params: [condition],
    result: BOOLEAN,
    run: (_, applies) => !applies,
  }),
  define({
    name: "ISBLANK",
    group: "Logik",
    syntax: "ISBLANK(wert)",
    description: "Ja, wenn ein Wert leer ist. 0 und Nein sind nicht leer.",
    examples: [
      ["ISBLANK({Notiz})", "Ja"],
      ["ISBLANK(0)", "Nein"],
    ],
    keywords: ["leer", "fehlt", "ausgefüllt", "vorhanden"],
    params: [anything],
    result: BOOLEAN,
    run: (_, value) => isBlank(value),
  }),
  define({
    name: "IFERROR",
    group: "Logik",
    syntax: "IFERROR(wert, ersatz)",
    description:
      "Gibt den Ersatz zurück, wenn sich der Wert nicht berechnen lässt.",
    examples: [
      ["IFERROR({Preis} / 0, 0)", "0,00\u00a0€"],
      ["IFERROR({Bestand} / 2, 0)", "4"],
    ],
    keywords: ["fehler", "abfangen", "ersatz", "wennfehler"],
    params: [lazy(anything), lazy(anything)],
    result: (call) => call.merge([0, 1]),
    run: (run, value, instead) => run.attempt(value, instead),
  }),
];
