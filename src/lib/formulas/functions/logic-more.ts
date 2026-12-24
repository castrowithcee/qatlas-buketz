import { fail } from "../errors";
import { BLANK, BOOLEAN } from "../types";
import { isBlank, isTrue } from "../values";
import {
  anything,
  condition,
  define,
  lazy,
  many,
  optional,
  text,
} from "./define";

export const moreLogicFunctions = [
  define({
    name: "XOR",
    group: "Logik",
    syntax: "XOR(bedingung, …)",
    description: "Ja, wenn eine ungerade Zahl von Bedingungen zutrifft.",
    examples: [["XOR({Aktiv}, {Bestand} < 5)", "Ja"]],
    keywords: ["entweder", "exklusiv", "xoder"],
    params: [many(condition)],
    result: BOOLEAN,
    run: (_, conditions) => conditions.filter(Boolean).length % 2 === 1,
  }),
  define({
    name: "BLANK",
    group: "Logik",
    syntax: "BLANK()",
    description: "Ein leerer Wert.",
    examples: [["IF({Bestand} > 0, {Bestand}, BLANK())", "8"]],
    keywords: ["leer", "nichts", "ohne wert"],
    params: [],
    result: BLANK,
    run: () => null,
  }),
  define({
    name: "ERROR",
    group: "Logik",
    syntax: "ERROR(text)",
    description: "Meldet einen Fehler mit eigenem Text.",
    examples: [
      ['IF({Bestand} < 0, ERROR("Bestand fehlt"), "In Ordnung")', "In Ordnung"],
    ],
    keywords: ["fehler", "meldung", "warnung", "abbrechen"],
    params: [optional(text)],
    result: BLANK,
    run: (_, message) =>
      fail("custom_error", message || "Die Formel meldet einen Fehler"),
  }),
  define({
    name: "ISERROR",
    group: "Logik",
    syntax: "ISERROR(wert)",
    description: "Ja, wenn sich der Wert nicht berechnen lässt.",
    examples: [
      ["ISERROR({Preis} / 0)", "Ja"],
      ["ISERROR({Preis} / 2)", "Nein"],
    ],
    keywords: ["fehler", "istfehler", "prüfen"],
    params: [lazy(anything)],
    result: BOOLEAN,
    run: (run, value) =>
      run.attempt(
        () => {
          value();
          return false;
        },
        () => true,
      ),
  }),
  define({
    name: "IFS",
    group: "Logik",
    syntax: "IFS(bedingung, ergebnis, …, sonst)",
    description:
      "Prüft Bedingungen der Reihe nach und gibt das Ergebnis der ersten zutreffenden zurück.",
    examples: [
      ['IFS({Bestand} = 0, "Leer", {Bestand} < 10, "Knapp", "Genug")', "Knapp"],
    ],
    keywords: ["wenns", "mehrere", "stufen", "staffel"],
    params: [many(lazy(anything), 2)],
    result(call) {
      const count = call.types.length;
      const results = call.types.flatMap((_, index) =>
        index % 2 === 1 || (count % 2 === 1 && index === count - 1)
          ? [index]
          : [],
      );
      return call.merge(results);
    },
    run(_, cases) {
      for (let index = 0; index + 1 < cases.length; index += 2) {
        if (isTrue(cases[index]!())) return cases[index + 1]!();
      }
      return cases.length % 2 === 1 ? cases.at(-1)!() : null;
    },
  }),
  define({
    name: "COALESCE",
    group: "Logik",
    syntax: "COALESCE(wert, …)",
    description: "Gibt den ersten Wert zurück, der nicht leer ist.",
    examples: [['COALESCE({Notiz}, "Keine Notiz")', "Keine Notiz"]],
    keywords: ["erster", "ersatz", "leer", "standardwert"],
    params: [many(lazy(anything))],
    result: (call) => call.merge([...call.types.keys()]),
    run(_, values) {
      for (const value of values) {
        const found = value();
        if (!isBlank(found)) return found;
      }
      return null;
    },
  }),
];
