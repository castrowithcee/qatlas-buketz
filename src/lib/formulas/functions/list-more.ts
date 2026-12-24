import { ITEMS_PER_STEP } from "../limits";
import { bitsOf } from "../run";
import { BOOLEAN, itemType, listOf, NUMBER, type Type } from "../types";
import {
  decimal,
  EntryValue,
  fold,
  isBlank,
  type Scalar,
  type Value,
} from "../values";
import { DateValue } from "../dates";
import { Decimal } from "decimal.js";
import {
  anything,
  condition,
  define,
  each,
  integer,
  list,
  many,
  optional,
  type Call,
  type Param,
} from "./define";
import { atLeast } from "./text-more";

const sortable: Param<Value> = {
  ...anything,
  needs: "ein einzelner Wert",
  accepts: ({ kind }) => kind !== "list",
};

const itemOfFirst = ({ types }: Call): Type => itemType(types[0]!);
const sameList = ({ types }: Call): Type => listOf(types[0]!);

/** Equal values have the same key, as with the = sign. */
function keyOf(value: Scalar): string {
  if (value instanceof Decimal) return `n${+value}`;
  if (value instanceof DateValue) return `d${value.at}`;
  if (value instanceof EntryValue) return `e${value.id}`;
  return typeof value === "string" ? `t${fold(value)}` : `b${value}`;
}

const COUNTED = (
  name: "COUNTA" | "COUNTALL",
  description: string,
  result: string,
) =>
  define({
    name,
    group: "Listen",
    syntax: `${name}(wert, …)`,
    description,
    examples: [[`${name}({Name}, {Notiz})`, result]],
    keywords: name === "COUNTA" ? ["anzahl2", "zählen"] : ["alle zählen"],
    params: [many(anything)],
    result: NUMBER,
    run: (_, values) =>
      decimal(
        values.reduce<number>(
          (count, value) =>
            count +
            (Array.isArray(value)
              ? value.length
              : name === "COUNTALL" || !isBlank(value)
                ? 1
                : 0),
          0,
        ),
      ),
  });

const picked = (
  name: "FIRST" | "LAST",
  description: string,
  result: string,
  keywords: string[],
) =>
  define({
    name,
    group: "Listen",
    syntax: `${name}(liste)`,
    description,
    examples: [[`${name}({Schlagworte})`, result]],
    keywords,
    params: [list],
    result: itemOfFirst,
    run: (_, items) => items.at(name === "FIRST" ? 0 : -1) ?? null,
  });

const unchanged = (
  name: "ARRAYCOMPACT" | "ARRAYFLATTEN",
  description: string,
) =>
  define({
    name,
    group: "Listen",
    syntax: `${name}(liste)`,
    description,
    examples: [[`${name}({Schlagworte})`, "Metall, Lager"]],
    keywords: ["leere entfernen", "flach"],
    params: [list],
    result: sameList,
    run: (_, items) => items,
  });

const unique = (name: "UNIQUE" | "ARRAYUNIQUE") =>
  define({
    name,
    group: "Listen",
    syntax: `${name}(liste)`,
    description: "Entfernt doppelte Werte aus einer Liste.",
    examples: [[`${name}(LIST("a", "A", "b"))`, "a, b"]],
    keywords: ["eindeutig", "doppelte", "duplikate"],
    params: [list],
    result: sameList,
    run(run, items) {
      run.spend(items.length);
      run.spendTexts(items);
      const found = new Map<string, Scalar>();
      for (const item of items) {
        const key = keyOf(item);
        if (!found.has(key)) found.set(key, item);
      }
      return [...found.values()];
    },
  });

export const moreListFunctions = [
  COUNTED("COUNTA", "Zählt die Werte, die nicht leer sind, auch Texte.", "1"),
  COUNTED("COUNTALL", "Zählt alle Werte, auch leere Angaben.", "2"),
  define({
    name: "COUNTIF",
    group: "Listen",
    syntax: "COUNTIF(liste, bedingung)",
    description: "Zählt die Werte, auf die eine Bedingung zutrifft.",
    examples: [["COUNTIF({Bestellungen.Betrag}, current > 60)", "1"]],
    keywords: ["zählenwenn", "bedingt zählen"],
    params: [list, each(condition)],
    result: NUMBER,
    run: (_, items, applies) =>
      decimal(items.filter((item, index) => applies(item, index + 1)).length),
  }),
  define({
    name: "SORT",
    group: "Listen",
    syntax: "SORT(liste, ausdruck)",
    description:
      "Ordnet eine Liste aufsteigend, auf Wunsch nach einem Ausdruck je Wert.",
    examples: [
      ["SORT({Schlagworte})", "Lager, Metall"],
      ["SORT({Bestellungen}, aktuell.Betrag)", "B-2, B-1"],
    ],
    keywords: ["sortieren", "ordnen", "reihenfolge"],
    params: [list, optional(each(sortable))],
    result: sameList,
    run(run, items, by) {
      run.spend(items.length * bitsOf(items.length));
      const keyed = items.map((item, index) => ({
        item,
        key: by ? by(item, index + 1) : item,
      }));
      keyed.sort(({ key: a }, { key: b }) => {
        // What has no key comes last.
        if (isBlank(a) || isBlank(b))
          return Number(isBlank(a)) - Number(isBlank(b));
        if (typeof a === "boolean" && typeof b === "boolean") {
          return Number(a) - Number(b);
        }
        return run.compare(a, b) ?? 0;
      });
      return keyed.map(({ item }) => item);
    },
  }),
  define({
    name: "REVERSE",
    group: "Listen",
    syntax: "REVERSE(liste)",
    description: "Dreht die Reihenfolge einer Liste um.",
    examples: [["REVERSE({Schlagworte})", "Lager, Metall"]],
    keywords: ["umkehren", "rückwärts"],
    params: [list],
    result: sameList,
    run: (_, items) => [...items].reverse(),
  }),
  unique("UNIQUE"),
  unique("ARRAYUNIQUE"),
  picked("FIRST", "Der erste Wert einer Liste.", "Metall", [
    "erster",
    "anfang",
  ]),
  picked("LAST", "Der letzte Wert einer Liste.", "Lager", ["letzter", "ende"]),
  define({
    name: "AT",
    group: "Listen",
    syntax: "AT(liste, stelle)",
    description: "Der Wert an einer Stelle der Liste, ab 1 gezählt.",
    examples: [["AT({Schlagworte}, 2)", "Lager"]],
    keywords: ["index", "stelle", "element"],
    params: [list, integer],
    result: itemOfFirst,
    run: (_, items, position) => items[position - 1] ?? null,
  }),
  define({
    name: "SLICE",
    group: "Listen",
    syntax: "SLICE(liste, start, anzahl)",
    description: "Ein Ausschnitt der Liste ab der Stelle start.",
    examples: [["SLICE({Schlagworte}, 2, 1)", "Lager"]],
    keywords: ["ausschnitt", "teil"],
    params: [list, integer, optional(integer)],
    result: sameList,
    run(run, items, start, count = items.length) {
      atLeast(start, 1, 1);
      atLeast(count, 0, 2);
      run.spend(items.length / ITEMS_PER_STEP);
      return items.slice(start - 1, start - 1 + count);
    },
  }),
  define({
    name: "INCLUDES",
    group: "Listen",
    syntax: "INCLUDES(liste, wert)",
    description: "Ja, wenn die Liste den Wert enthält.",
    examples: [['INCLUDES({Schlagworte}, "lager")', "Ja"]],
    keywords: ["enthält", "vorhanden"],
    params: [list, anything],
    result(call) {
      // Only asked for its errors: values that are never equal.
      call.merge([0, 1], true);
      return BOOLEAN;
    },
    run(run, items, value) {
      run.spend(items.length);
      return items.some((item) => run.equal(item, value));
    },
  }),
  define({
    name: "SOME",
    group: "Listen",
    syntax: "SOME(liste, bedingung)",
    description: "Ja, wenn die Bedingung auf mindestens einen Wert zutrifft.",
    examples: [["SOME({Bestellungen.Betrag}, current > 60)", "Ja"]],
    keywords: ["einer", "irgendein", "mindestens"],
    params: [list, each(condition)],
    result: BOOLEAN,
    run: (_, items, applies) =>
      items.some((item, index) => applies(item, index + 1)),
  }),
  define({
    name: "EVERY",
    group: "Listen",
    syntax: "EVERY(liste, bedingung)",
    description: "Ja, wenn die Bedingung auf jeden Wert zutrifft.",
    examples: [["EVERY({Bestellungen.Betrag}, current > 60)", "Nein"]],
    keywords: ["alle", "jeder"],
    params: [list, each(condition)],
    result: BOOLEAN,
    run: (_, items, applies) =>
      items.every((item, index) => applies(item, index + 1)),
  }),
  define({
    name: "FIND_FIRST",
    group: "Listen",
    syntax: "FIND_FIRST(liste, bedingung)",
    description: "Der erste Wert, auf den die Bedingung zutrifft.",
    examples: [["FIND_FIRST({Bestellungen}, aktuell.Betrag < 60)", "B-2"]],
    keywords: ["finden", "erster treffer", "suchen"],
    params: [list, each(condition)],
    result: itemOfFirst,
    run: (_, items, applies) =>
      items.find((item, index) => applies(item, index + 1)) ?? null,
  }),
  define({
    name: "LIST",
    group: "Listen",
    syntax: "LIST(wert, …)",
    description:
      "Macht aus Werten und Listen eine Liste, leere Werte fallen weg.",
    examples: [['LIST("a", "", {Schlagworte})', "a, Metall, Lager"]],
    keywords: ["liste", "zusammenfügen", "aneinanderhängen", "concat"],
    params: [many(anything)],
    result: (call) => listOf(call.merge([...call.types.keys()], true)),
    run(run, values) {
      const items: Scalar[] = [];
      for (const value of values) {
        if (value === null) continue;
        const added = Array.isArray(value) ? value : [value];
        run.reserveList(items.length + added.length);
        run.spend(added.length / ITEMS_PER_STEP);
        for (const item of added) items.push(item);
      }
      return items;
    },
  }),
  unchanged("ARRAYCOMPACT", "Gibt die Liste ohne leere Werte zurück."),
  unchanged("ARRAYFLATTEN", "Gibt die Liste als eine flache Liste zurück."),
];
