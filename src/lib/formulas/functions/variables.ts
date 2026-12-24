import { BLANK } from "../types";
import { define } from "./define";

export const variableFunctions = [
  define({
    name: "LET",
    group: "Variablen",
    syntax: "LET(name, wert, …, ausdruck)",
    description:
      "Gibt Zwischenergebnissen einen Namen, den der Ausdruck am Ende verwendet.",
    examples: [
      ["LET(netto, {Preis} / 1.19, ROUND(netto, 2))", "10,50\u00a0€"],
      ["LET(a, 2, b, a * 3, a + b)", "8"],
    ],
    keywords: ["variable", "merken", "zwischenergebnis", "definieren"],
    // Part of the grammar, because its names are not values. Nothing calls it.
    params: [],
    result: BLANK,
    run: () => null,
  }),
];
