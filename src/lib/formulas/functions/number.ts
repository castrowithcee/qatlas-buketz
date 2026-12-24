import { round, ZERO } from "../values";
import { itemType, NUMBER, type Type } from "../types";
import {
  define,
  integer,
  many,
  number,
  numbers,
  optional,
  ordered,
  type Call,
} from "./define";

/** The type of any one of the numbers or dates in all arguments. */
export const anyOfAll = (call: Call): Type =>
  call.merge([...call.types.keys()], true);

/** The same for numbers alone, which keep their format. */
const sumOfAll = (call: Call): Type => {
  const type = anyOfAll(call);
  return type.kind === "blank" ? NUMBER : type;
};

/** Of a result that has the format of an argument. */
export const sameNumber = ({ types }: Call): Type => {
  const type = types[0] ? itemType(types[0]) : NUMBER;
  return type.kind === "blank" ? NUMBER : type;
};

export const numberFunctions = [
  define({
    name: "ROUND",
    group: "Zahl",
    syntax: "ROUND(zahl, stellen)",
    description:
      "Rundet kaufmännisch auf so viele Nachkommastellen, ohne Angabe auf eine ganze Zahl.",
    examples: [
      ["ROUND(2.345, 2)", "2,35"],
      ["ROUND({Bestand} / 3)", "3"],
      ["ROUND(1234, -2)", "1200"],
    ],
    keywords: ["runden", "nachkommastellen", "gerundet"],
    params: [number, optional(integer)],
    result: sameNumber,
    // No number has more digits than this on either side.
    run: (_, value, places = 0) =>
      round(value, Math.max(-400, Math.min(400, places))),
  }),
  define({
    name: "SUM",
    group: "Zahl",
    syntax: "SUM(zahl, …)",
    description: "Zählt Zahlen und Listen von Zahlen zusammen.",
    examples: [
      ["SUM(1, 2, 3.5)", "6,5"],
      ["SUM({Bestellungen.Betrag})", "150,00\u00a0€"],
    ],
    keywords: ["summe", "zusammenzählen", "addieren", "gesamt"],
    params: [many(numbers)],
    result: sumOfAll,
    run(run, parts) {
      const all = parts.flat();
      run.spend(all.length);
      return all.reduce((sum, value) => sum.plus(value), ZERO);
    },
  }),
  ...(
    [
      ["MIN", "kleinste", "früheste", 1, ["minimum"]],
      ["MAX", "größte", "späteste", -1, ["maximum", "höchste"]],
    ] as const
  ).map(([name, smallest, earliest, sign, words]) =>
    define({
      name,
      group: "Zahl",
      syntax: `${name}(zahl, …)`,
      description: `Gibt die ${smallest} Zahl oder das ${earliest} Datum zurück.`,
      examples: [
        [`${name}(4, 9)`, sign > 0 ? "4" : "9"],
        [
          `${name}({Bestellungen.Betrag})`,
          sign > 0 ? "50,00\u00a0€" : "100,00\u00a0€",
        ],
      ],
      keywords: [smallest, earliest, ...words],
      params: [many(ordered)],
      result: anyOfAll,
      run(run, parts) {
        const all = parts.flat();
        run.spend(all.length);
        return all.reduce(
          (best, value) =>
            run.compare(value, best)! * sign < 0 ? value : best,
          all[0] ?? null,
        );
      },
    }),
  ),
];
