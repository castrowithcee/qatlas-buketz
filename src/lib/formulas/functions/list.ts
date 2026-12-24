import { listOf, NUMBER, TEXT } from "../types";
import { decimal, isBlank, type Scalar } from "../values";
import {
  anything,
  condition,
  define,
  each,
  list,
  many,
  optional,
  text,
  texts,
} from "./define";

const join = (name: "JOIN" | "ARRAYJOIN") =>
  define({
    name,
    group: "Listen",
    syntax: `${name}(liste, trenner)`,
    description:
      "Verbindet die Werte einer Liste zu einem Text, ohne Trenner mit Komma.",
    examples: [
      [`${name}({Schlagworte}, " / ")`, "Metall / Lager"],
      [`${name}({Bestellungen})`, "B-1, B-2"],
    ],
    keywords: ["verbinden", "auflisten", "trennzeichen", "textverketten"],
    params: [texts, optional(text)],
    result: TEXT,
    run: (run, items, separator = ", ") => run.join(items, separator),
  });

export const listFunctions = [
  define({
    name: "COUNT",
    group: "Listen",
    syntax: "COUNT(liste, …)",
    description:
      "Zählt alle Werte, die nicht leer sind, also anders als in Airtable nicht nur Zahlen.",
    examples: [
      ["COUNT({Bestellungen})", "2"],
      ["COUNT({Name}, {Notiz})", "1"],
    ],
    keywords: ["zählen", "anzahl", "einträge", "wie viele"],
    params: [many(list)],
    result: NUMBER,
    run: (_, lists) =>
      decimal(lists.reduce((count, { length }) => count + length, 0)),
  }),
  define({
    name: "MAP",
    group: "Listen",
    syntax: "MAP(liste, ausdruck)",
    description:
      "Rechnet denselben Ausdruck für jeden Wert einer Liste, der darin current oder aktuell heißt.",
    examples: [
      [
        "MAP({Bestellungen}, aktuell.Betrag * 2)",
        "200,00\u00a0€, 100,00\u00a0€",
      ],
      ['MAP({Schlagworte}, index & ". " & current)', "1. Metall, 2. Lager"],
    ],
    keywords: ["jeder", "umwandeln", "schleife", "alle", "berechnen"],
    params: [list, each(anything)],
    result: ({ types }) => listOf(types[1]!),
    run(run, items, calculate) {
      const results: Scalar[] = [];
      for (const [index, item] of items.entries()) {
        const value = calculate(item, index + 1);
        if (isBlank(value)) continue;
        const values = Array.isArray(value) ? value : [value as Scalar];
        run.reserveList(results.length + values.length);
        results.push(...values);
      }
      return results;
    },
  }),
  define({
    name: "FILTER",
    group: "Listen",
    syntax: "FILTER(liste, bedingung)",
    description:
      "Behält die Werte einer Liste, auf die eine Bedingung zutrifft. Der geprüfte Wert heißt darin current oder aktuell.",
    examples: [
      ["FILTER({Bestellungen}, aktuell.Betrag > 60)", "B-1"],
      ["SUM(FILTER({Bestellungen.Betrag}, current > 60))", "100,00\u00a0€"],
    ],
    keywords: ["filtern", "auswählen", "behalten", "nur", "passend"],
    params: [list, each(condition)],
    result: ({ types }) => listOf(types[0]!),
    run: (_, items, applies) =>
      items.filter((item, index) => applies(item, index + 1)),
  }),
  join("JOIN"),
  join("ARRAYJOIN"),
];
