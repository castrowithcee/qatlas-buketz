import type { Decimal } from "decimal.js";
import { Fault, type FormulaError, type Range } from "./errors";
import type { NamePart, Operator, Token } from "./lexer";
import { MAX_NESTING } from "./limits";
import { decimal, inRange } from "./values";

/** A field or variable after a dot. */
export type Step = Range & { parts: NamePart[] };

export type Node = Range &
  (
    | { kind: "number"; value: Decimal }
    | { kind: "text"; value: string }
    | { kind: "boolean"; value: boolean }
    /** Without braces: a variable, a field or a truth value. */
    | { kind: "name"; name: string }
    | { kind: "field"; parts: NamePart[] }
    | { kind: "path"; base: Node; steps: Step[] }
    /** Operators of the same rank, from left to right. Not nested, because it can be long. */
    | { kind: "chain"; first: Node; rest: Link[] }
    | { kind: "minus"; operand: Node }
    | { kind: "call"; name: Range & { text: string }; args: Node[] }
    | { kind: "let"; name: Range; pairs: LetPair[]; body: Node }
    /** Stands for what the lexer has refused. */
    | { kind: "bad" }
  );
export type Link = { operator: Operator; at: Range; operand: Node };
export type LetPair = { name: Range & { text: string }; value: Node };

/** From weak to strong. */
const RANKS: Operator[][] = [
  ["=", "!=", "<", "<=", ">", ">="],
  ["&"],
  ["+", "-"],
  ["*", "/"],
];

class SyntaxStop {
  constructor(readonly error: FormulaError) {}
}

type Significant = Exclude<Token, { kind: "space" }>;

/** The node is null when the structure is broken, which ends the reading. */
export function parse(tokens: Token[]): {
  node: Node | null;
  errors: FormulaError[];
} {
  const errors = tokens.flatMap(({ error }) => (error ? [error] : []));
  const parser = new Parser(
    tokens.filter(
      (token): token is Significant =>
        token.kind !== "space" && !(token.kind === "bad" && !token.operand),
    ),
  );
  try {
    return { node: parser.formula(), errors };
  } catch (stop) {
    if (!(stop instanceof SyntaxStop)) throw stop;
    // What the lexer has refused is most likely the reason.
    return { node: null, errors: errors.length > 0 ? errors : [stop.error] };
  }
}

class Parser {
  private at = 0;
  private depth = 0;
  /** The brackets that are still open. */
  private readonly open: Range[] = [];

  constructor(private readonly tokens: Significant[]) {}

  formula(): Node {
    if (this.tokens.length === 0) {
      this.stop(
        { start: 0, end: 0 },
        "Schreib eine Formel oder wähl ein Feld",
        "empty",
      );
    }
    const node = this.expression(0);
    const next = this.tokens[this.at];
    if (next) this.unexpected(next, "Hier fehlt ein Rechenzeichen");
    return node;
  }

  private expression(rank: number): Node {
    const operators = RANKS[rank];
    if (!operators) return this.sign();
    const first = this.expression(rank + 1);
    const rest: Link[] = [];
    for (;;) {
      const token = this.tokens[this.at];
      if (token?.kind !== "operator" || !operators.includes(token.operator)) {
        break;
      }
      this.at++;
      const operand = this.expression(rank + 1);
      rest.push({
        operator: token.operator,
        at: { start: token.start, end: token.end },
        operand,
      });
    }
    return rest.length === 0
      ? first
      : {
          kind: "chain",
          start: first.start,
          end: rest.at(-1)!.operand.end,
          first,
          rest,
        };
  }

  private sign(): Node {
    const token = this.tokens[this.at];
    if (token?.kind !== "operator" || token.operator !== "-") {
      return this.path();
    }
    this.at++;
    const operand = this.nested(token, () => this.sign());
    return { kind: "minus", start: token.start, end: operand.end, operand };
  }

  private nested<T>(at: Range, read: () => T): T {
    if (++this.depth > MAX_NESTING) {
      this.stop(at, "Die Formel ist zu tief verschachtelt", "too_deep");
    }
    const result = read();
    this.depth--;
    return result;
  }

  private path(): Node {
    const base = this.value();
    const steps: Step[] = [];
    while (this.tokens[this.at]?.kind === "dot") {
      const dot = this.tokens[this.at++]!;
      const token = this.tokens[this.at];
      if (token?.kind !== "name" && token?.kind !== "field") {
        this.stop(dot, "Nach „.“ fehlt der Name eines Felds");
      }
      this.at++;
      steps.push({
        start: token.start,
        end: token.end,
        parts: token.kind === "field" ? token.parts : [{ name: token.name }],
      });
    }
    return steps.length === 0
      ? base
      : {
          kind: "path",
          start: base.start,
          end: steps.at(-1)!.end,
          base,
          steps,
        };
  }

  private value(): Node {
    const token = this.tokens[this.at];
    if (!token) this.missingValue(token);
    const { start, end } = token;
    switch (token.kind) {
      case "number":
        this.at++;
        try {
          return {
            kind: "number",
            start,
            end,
            value: inRange(decimal(token.text).toSignificantDigits(34)),
          };
        } catch (error) {
          if (!(error instanceof Fault)) throw error;
          return this.stop(token, "Diese Zahl ist zu groß", "number_range");
        }
      case "text":
        this.at++;
        return { kind: "text", start, end, value: token.value };
      case "field":
        this.at++;
        return { kind: "field", start, end, parts: token.parts };
      case "bad":
        this.at++;
        return { kind: "bad", start, end };
      case "name":
        this.at++;
        return this.tokens[this.at]?.kind === "open"
          ? this.call({ start, end, text: token.name })
          : { kind: "name", start, end, name: token.name };
      case "open": {
        const node = this.brackets(token, () => this.expression(0));
        return { ...node, start, end: this.tokens[this.at - 1]!.end };
      }
      default:
        return this.missingValue(token);
    }
  }

  /** Reads from the opening bracket to the closing one. */
  private brackets<T>(open: Significant, read: () => T): T {
    this.at++;
    this.open.push(open);
    const result = this.nested(open, read);
    const next = this.tokens[this.at];
    if (next?.kind !== "close") {
      this.unexpected(
        next,
        "Hier wird ein Rechenzeichen oder eine Klammer gebraucht",
      );
    }
    this.at++;
    this.open.pop();
    return result;
  }

  private call(name: Range & { text: string }): Node {
    const open = this.tokens[this.at]!;
    const word = name.text.toUpperCase();
    if (word === "LET") {
      const parts = this.brackets(open, () => this.letParts(name));
      const { end } = this.tokens[this.at - 1]!;
      return { kind: "let", start: name.start, end, name, ...parts };
    }
    const args = this.brackets(open, () => this.args());
    const { end } = this.tokens[this.at - 1]!;
    return (word === "TRUE" || word === "FALSE") && args.length === 0
      ? { kind: "boolean", start: name.start, end, value: word === "TRUE" }
      : { kind: "call", start: name.start, end, name, args };
  }

  private args(): Node[] {
    if (this.tokens[this.at]?.kind === "close") return [];
    const args = [this.expression(0)];
    while (this.tokens[this.at]?.kind === "comma") {
      this.at++;
      args.push(this.expression(0));
    }
    this.closeSoon();
    return args;
  }

  /** Name, value, …, and at last the expression that uses them. */
  private letParts(call: Range): { pairs: LetPair[]; body: Node } {
    const pairs: LetPair[] = [];
    for (;;) {
      const token = this.tokens[this.at];
      const isPair =
        token?.kind === "name" && this.tokens[this.at + 1]?.kind === "comma";
      if (!isPair) {
        if (pairs.length === 0) {
          this.stop(
            token ?? call,
            "LET beginnt mit einem Namen und einem Wert, zum Beispiel LET(summe, 1 + 2, summe * 3)",
          );
        }
        const body = this.expression(0);
        if (this.tokens[this.at]?.kind === "comma") {
          this.stop(
            body,
            "Vor jedem weiteren Wert steht in LET ein Name, am Ende steht ein einziger Ausdruck",
          );
        }
        this.closeSoon();
        return { pairs, body };
      }
      this.at += 2;
      const value = this.expression(0);
      pairs.push({
        name: { start: token.start, end: token.end, text: token.name },
        value,
      });
      const next = this.tokens[this.at];
      if (next?.kind === "close") {
        this.stop(
          token,
          "In LET fehlt am Ende der Ausdruck, der die Namen verwendet",
        );
      }
      if (next?.kind !== "comma") {
        this.unexpected(next, "Hier fehlt ein Komma oder ein Rechenzeichen");
      }
      this.at++;
    }
  }

  private closeSoon() {
    const next = this.tokens[this.at];
    if (next?.kind !== "close") {
      this.unexpected(next, "Hier fehlt ein Komma oder ein Rechenzeichen");
    }
  }

  private missingValue(token: Significant | undefined): never {
    const before = this.tokens[this.at - 1];
    if (before?.kind === "operator") {
      this.stop(before, `Nach „${before.operator}“ fehlt ein Wert`);
    }
    if (!token) return this.unexpected(token, "Hier fehlt ein Wert");
    if (token.kind === "operator") {
      this.stop(token, `Vor „${token.operator}“ fehlt ein Wert`);
    }
    this.stop(
      token,
      token.kind === "close" && !before
        ? "Diese Klammer wurde nie geöffnet"
        : "Hier fehlt ein Wert",
    );
  }

  /** Something other than what the message asks for. Undefined is the end. */
  private unexpected(token: Significant | undefined, message: string): never {
    const open = this.open.at(-1);
    if (!token) {
      if (open) {
        this.stop(open, "Klammer fehlt: Diese hier wird nicht geschlossen");
      }
      this.stop(this.tokens[this.at - 1]!, message);
    }
    if (token.kind === "close") {
      this.stop(token, "Klammer zu viel: Diese hier wurde nie geöffnet");
    }
    if (token.kind === "comma") {
      const [before, after] = [
        this.tokens[this.at - 1],
        this.tokens[this.at + 1],
      ];
      if (before?.kind === "number" && after?.kind === "number") {
        throw new SyntaxStop(
          decimalComma(before, after, `${before.text}.${after.text}`),
        );
      }
      this.stop(token, "Dieses Komma steht außerhalb einer Funktion");
    }
    this.stop(token, message);
  }

  private stop(
    { start, end }: Range,
    message: string,
    code: FormulaError["code"] = "syntax",
  ): never {
    throw new SyntaxStop({ code, start, end, message });
  }
}

export const decimalComma = (
  before: Range,
  after: Range,
  replacement: string,
): FormulaError => ({
  code: "syntax",
  start: before.start,
  end: after.end,
  message: "Dezimalzahlen stehen in Formeln mit Punkt, zum Beispiel 12.90",
  suggestion: { text: `Schreib ${replacement}`, replacement },
});
