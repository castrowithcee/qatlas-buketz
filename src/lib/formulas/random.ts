import { DEFINITIONS } from "./functions";
import type { FunctionDefinition, Param } from "./functions/define";
import { BOOLEAN, DAY, listOf, NUMBER, TEXT, type Type } from "./types";

/**
 * Random formulas about the entry in example.ts, for tests alone. The same seed makes the same ones
 * everywhere. Most of them are right, some hold a type that does not fit.
 */

const KINDS = ["text", "number", "date", "boolean"] as const;
type Kind = (typeof KINDS)[number];
const TYPES: Record<Kind, Type> = {
  text: TEXT,
  number: NUMBER,
  date: DAY,
  boolean: BOOLEAN,
};

const VALUES: Record<Kind, string[]> = {
  text: [
    ...["{Name}", "{Lieferant}", "{Lieferant.Region}", "{Notiz}", '""', '"a"'],
    ...['"Äpfel, ẞ İ Σς 🧀"', '"24.12.2026"', "'1.234,5 %'", '"a-b-a"'],
  ],
  number: [
    ...[
      "{Preis}",
      "{Bestand}",
      "{Rabatt}",
      "0",
      "1",
      "2",
      "-3",
      "0.1",
      "1.005",
    ],
    ...["1000000000000.5", "POWER(10, 300)", "PI()", "2026", "1/3"],
  ],
  date: [
    ...["{Lieferdatum}", "{Angelegt am}", "TODAY()", "NOW()"],
    ...["DATE(2028, 2, 29)", 'DATETIME_PARSE("2026-03-29 02:30")'],
  ],
  boolean: ["{Aktiv}", "ja", "FALSE()", "TRUE"],
};
const LISTS: Record<Kind, string[]> = {
  text: ["{Schlagworte}", "{Bestellungen}", '"a"', "{Notiz}"],
  number: ["{Bestellungen.Betrag}", "LIST(3, 1, 2)", "{Bestand}"],
  date: ["{Bestellungen.Datum}", "LIST(TODAY(), NOW())"],
  boolean: ["LIST(ja, nein, ja)"],
};
const UNITS = ["Tage", "Monate", "years", "h", "m", "M", "Woche", "Quartal"];
const PATTERNS = ["a", "[a-z]+", "\\d+", "(\\w)(.)", "\\p{L}*", "x|$", "(?i)Ä"];
const DATE_PATTERNS = [
  "DD.MM.YYYY HH:mm",
  "dddd [KW] WW",
  "D/M/YY h A",
  "MMM Q",
];
const ZONES = ["UTC", "Europe/Berlin", "America/New_York", "Asia/Kathmandu"];

const resultOf = ({ result }: FunctionDefinition) =>
  typeof result === "function" ? null : result;
const CALLABLE = DEFINITIONS.filter(({ name }) => name !== "LET");

export class RandomFormulas {
  /** What can be used by its name, the innermost last. */
  private readonly names: { name: string; kind: Kind }[] = [];

  constructor(private state: number) {}

  /** From 0 to 1, by the generator mulberry32. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  }

  pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.next() * from.length)]!;
  }

  /** A formula of any type. */
  formula(depth = 3): string {
    return this.next() < 0.2
      ? this.list(this.pick(KINDS), depth)
      : this.value(this.pick(KINDS), depth);
  }

  readonly functions = CALLABLE.map(({ name }) => name);

  /** A formula that starts with this function. */
  callOf(name: string, depth = 1): string {
    const definition = CALLABLE.find((known) => known.name === name)!;
    const result = resultOf(definition);
    const kind = KINDS.find((known) => known === result?.kind);
    return this.call(definition, kind ?? this.pick(KINDS), depth);
  }

  /** Signs of formulas in any order, hardly ever right. */
  noise(): string {
    return Array.from({ length: 1 + Math.floor(this.next() * 25) }, () =>
      this.pick([
        ...[
          "(",
          ")",
          ",",
          ".",
          "{",
          "}",
          '"',
          "'",
          "\\",
          "SUM(",
          "IF(",
          "LET(",
        ],
        ...[
          "MAP(",
          "{Preis}",
          "{Lieferant",
          ".Region}",
          "Name",
          "x",
          "1",
          "1.5",
        ],
        ...["+", "-", "&", "=", "<", " ", "„", "“", "😀", "\ud83d", "\0", "#"],
        ...["{#", "%", "aktuell", "index", "\n", ";", "TRUE()", "ja", "Summe("],
      ]),
    ).join("");
  }

  private value(wanted: Kind, depth: number): string {
    const kind = this.next() < 0.03 ? this.pick(KINDS) : wanted;
    const known = this.names.filter((name) => name.kind === kind);
    if (known.length > 0 && this.next() < 0.3) return this.pick(known).name;
    if (depth <= 0 || this.next() < 0.15) return this.pick(VALUES[kind]);
    const next = () => this.value(kind, depth - 1);
    const chance = this.next();
    if (chance < 0.25) return this.operation(kind, depth - 1);
    if (chance < 0.35) return this.variable(depth, next);
    if (chance < 0.4) return `(${next()})`;
    const fitting = CALLABLE.filter((definition) => {
      const result = resultOf(definition);
      return !result || result.kind === kind || result.kind === "blank";
    });
    return this.call(this.pick(fitting), kind, depth - 1);
  }

  private list(kind: Kind, depth: number): string {
    if (depth <= 0 || this.next() < 0.3) return this.pick(LISTS[kind]);
    const next = () => this.list(kind, depth - 1);
    if (this.next() < 0.1) return this.variable(depth, next);
    const names = [
      "MAP",
      "FILTER",
      "SORT",
      "UNIQUE",
      "REVERSE",
      "SLICE",
      "LIST",
    ];
    const name = this.pick(kind === "text" ? [...names, "SPLIT"] : names);
    const definition = CALLABLE.find((known) => known.name === name)!;
    return this.call(definition, kind, depth - 1);
  }

  private operation(kind: Kind, depth: number): string {
    const [left, right] = [kind, kind].map((same) => this.value(same, depth));
    if (kind === "text") return `${left} & ${this.formula(depth)}`;
    if (kind === "number") {
      const isMinus = this.next() < 0.2;
      return isMinus
        ? `-${left}`
        : `${left} ${this.pick([..."+-*/"])} ${right}`;
    }
    if (kind === "date") {
      return `${left} ${this.pick([..."+-"])} ${this.value("number", depth)}`;
    }
    const compared = this.pick(KINDS);
    const operators =
      compared === "boolean" ? ["=", "!="] : ["=", "<", ">=", ">"];
    return `(${this.value(compared, depth)} ${this.pick(operators)} ${this.value(compared, depth)})`;
  }

  private variable(depth: number, body: () => string): string {
    const kind = this.pick(KINDS);
    const name = `v${this.names.length}`;
    const value = this.value(kind, depth - 1);
    return `LET(${name}, ${value}, ${this.within([{ name, kind }], body)})`;
  }

  private within(names: { name: string; kind: Kind }[], inner: () => string) {
    this.names.push(...names);
    const text = inner();
    this.names.length -= names.length;
    return text;
  }

  private call(definition: FunctionDefinition, kind: Kind, depth: number) {
    const { name, params } = definition;
    const args: string[] = [];
    // The list and what it is used for go together.
    const items = this.next() < 0.7 ? kind : this.pick(KINDS);
    const read = (param: Param<unknown>) => {
      const argument = () =>
        this.argument(name, param, args.length, kind, items, depth);
      args.push(
        param.mode === "each"
          ? this.within(
              [
                { name: this.pick(["current", "aktuell"]), kind: items },
                { name: "index", kind: "number" },
              ],
              argument,
            )
          : argument(),
      );
    };
    for (const param of params) {
      if (param.optional && this.next() < 0.4) break;
      const count =
        param.many === undefined ? 1 : param.many + this.pick([0, 0, 1, 2]);
      for (let index = 0; index < count; index++) read(param);
    }
    return `${name}(${args.join(", ")})`;
  }

  private argument(
    name: string,
    param: Param<unknown>,
    index: number,
    kind: Kind,
    items: Kind,
    depth: number,
  ): string {
    if (this.next() < 0.95) {
      if (param.needs === "eine Einheit") return `"${this.pick(UNITS)}"`;
      if (param.needs === "ein Wochentag") return '"Monday"';
      if (param.needs.startsWith("ein Muster")) {
        return `"${this.pick(PATTERNS)}"`;
      }
      if (name === "DATETIME_PARSE" && index === 0) {
        return this.pick(['"24.12.2026 18:00"', '"2027-01-01"', "{Notiz}"]);
      }
      if (name.startsWith("DATETIME_") && param.needs === "Text") {
        return `"${this.pick(index === 1 ? DATE_PATTERNS : ZONES)}"`;
      }
      if (name === "DATEVALUE")
        return `"${this.pick(["1.2.2026", "2024-02-29"])}"`;
      if (name === "VALUE")
        return this.pick(['"1.234,5"', '"19 %"', "{Bestand}"]);
      // Conditions of these stand where every other argument is a result.
      if (name === "IFS" && index % 2 === 0)
        return this.value("boolean", depth);
      if (name === "SWITCH" && index === 0) return this.value(items, depth);
      if (name === "SWITCH" && index % 2 === 1) return this.value(items, depth);
    }
    if (param.needs === "eine Zahl" && this.next() < 0.4) {
      return this.pick(["1", "2", "3", "10"]);
    }
    const isList = param.needs === "eine Liste";
    const fitting = KINDS.filter((other) => param.accepts(TYPES[other]));
    const wanted = isList ? items : kind;
    const type = fitting.includes(wanted) ? wanted : this.pick(fitting);
    const takesList =
      param.accepts(listOf(TYPES[type])) && param.many !== undefined;
    return isList || (takesList && this.next() < 0.2)
      ? this.list(type, depth)
      : this.value(type, depth);
  }
}
