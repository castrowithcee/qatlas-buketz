import type { FormulaError, FormulaErrorCode, Range } from "./errors";

/** Cuts a formula into tokens. They cover all of it, whatever it holds. */

/** A field by its id, or by a name as it is written. */
export type NamePart = { id: string } | { name: string };

export type Operator =
  "+" | "-" | "*" | "/" | "&" | "=" | "!=" | "<" | "<=" | ">" | ">=";

export type Token = Range & {
  /** What is wrong with it. The rest of the token is what was probably meant. */
  error?: FormulaError;
} & (
    | { kind: "space" }
    | { kind: "number"; text: string }
    | { kind: "text"; value: string }
    | { kind: "name"; name: string }
    /** Names in braces, cut at their dots. */
    | { kind: "field"; parts: NamePart[] }
    | { kind: "operator"; operator: Operator }
    | { kind: "open" | "close" | "comma" | "dot" }
    /** Stands for a value or for nothing. */
    | { kind: "bad"; operand: boolean }
  );

const UUID = /^#[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SPACE = /[\s\u200b\ufeff]+/uy;
const NUMBER = /\d+(?:\.\d+)?|\.\d+/y;
const NAME = /[\p{L}_][\p{L}\p{M}\p{N}_]*/uy;
const OPERATOR = /<=|>=|!=|<>|==|&&|\|\||\*\*|[-+*/&=<>≤≥≠×·÷−–—^%;]/uy;
const OPEN_FIELD = /\{[^{}\n(),;"&*+/=<>]*/y;
const CURLY_TEXT = /[„“”‚‘’«»][^„“”‚‘’«»"]*[„“”‚‘’«»"]?/uy;

const OPERATORS = new Map<string, Operator>([
  ...(["+", "-", "*", "/", "&", "=", "!=", "<", "<=", ">", ">="] as const).map(
    (operator) => [operator, operator] as const,
  ),
  ["<>", "!="],
]);

/** Written in other places, with what it means here. */
const FOREIGN: Record<string, [meant: Operator, message: string]> = {
  "==": ["=", "Zum Vergleichen genügt ein „=“"],
  "≤": ["<=", "Kleiner oder gleich schreibst du „<=“"],
  "≥": [">=", "Größer oder gleich schreibst du „>=“"],
  "≠": ["!=", "Ungleich schreibst du „!=“"],
  "×": ["*", "Zum Multiplizieren nimm „*“"],
  "·": ["*", "Zum Multiplizieren nimm „*“"],
  "÷": ["/", "Zum Teilen nimm „/“"],
  "−": ["-", "Das ist kein Minuszeichen"],
  "–": ["-", "Das ist kein Minuszeichen"],
  "—": ["-", "Das ist kein Minuszeichen"],
};
/** The same, where no other sign can take its place. */
const FOREIGN_WORDS: Record<string, string> = {
  "&&": "Für „und“ nimm AND(bedingung, bedingung)",
  "||": "Für „oder“ nimm OR(bedingung, bedingung)",
  "**": "Für Potenzen nimm POWER(basis, exponent)",
  "^": "Für Potenzen nimm POWER(basis, exponent)",
};

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < source.length) {
    const token = nextToken(source, at);
    tokens.push(token);
    at = token.end;
  }
  return tokens;
}

function nextToken(source: string, start: number): Token {
  const match = (pattern: RegExp) => {
    pattern.lastIndex = start;
    return pattern.exec(source)?.[0] ?? null;
  };
  const range = (length: number) => ({ start, end: start + length });
  const error = (
    length: number,
    code: FormulaErrorCode,
    message: string,
    suggestion?: FormulaError["suggestion"],
  ): FormulaError => ({
    code,
    ...range(length),
    message,
    ...(suggestion && { suggestion }),
  });

  const sign = source[start]!;
  if (sign === '"' || sign === "'") {
    const end = closingAt(source, start, sign);
    if (end !== null) {
      return {
        kind: "text",
        start,
        end,
        value: unescapeText(source.slice(start + 1, end - 1)),
      };
    }
    const rest = source.length - start;
    return {
      kind: "bad",
      operand: true,
      ...range(rest),
      error: error(rest, "syntax", "Am Ende fehlt das Anführungszeichen"),
    };
  }
  if (sign === "{") {
    const end = closingAt(source, start, "}");
    if (end !== null) {
      return {
        kind: "field",
        start,
        end,
        parts: splitName(source.slice(start + 1, end - 1)),
      };
    }
    const { length } = match(OPEN_FIELD)!.trimEnd();
    return {
      kind: "bad",
      operand: true,
      ...range(length),
      error: error(
        length,
        "syntax",
        "Hier fehlt die schließende Klammer }",
        length > 1
          ? {
              text: "Schließ den Feldnamen mit }",
              replacement: `${source.slice(start, start + length)}}`,
            }
          : undefined,
      ),
    };
  }
  const single = { "(": "open", ")": "close", ",": "comma" } as const;
  if (sign === "(" || sign === ")" || sign === ",") {
    return { kind: single[sign], ...range(1) };
  }
  const space = match(SPACE);
  if (space) return { kind: "space", ...range(space.length) };
  const number = match(NUMBER);
  if (number) return { kind: "number", ...range(number.length), text: number };
  if (sign === ".") return { kind: "dot", ...range(1) };
  const name = match(NAME);
  if (name) return { kind: "name", ...range(name.length), name };

  const curly = match(CURLY_TEXT);
  if (curly) {
    const { length } = curly;
    const text = curly.slice(1).replace(/[„“”‚‘’«»"]$/u, "");
    return {
      kind: "text",
      ...range(length),
      value: text,
      error: error(
        length,
        "syntax",
        'Text steht in geraden Anführungszeichen, zum Beispiel "Text"',
        {
          text: "Nimm gerade Anführungszeichen",
          replacement: quoteText(text),
        },
      ),
    };
  }
  const operator = match(OPERATOR);
  if (operator) {
    const { length } = operator;
    const known = OPERATORS.get(operator);
    if (known) return { kind: "operator", ...range(length), operator: known };
    if (operator === ";") {
      return {
        kind: "comma",
        ...range(1),
        error: error(1, "syntax", "Angaben trennst du mit einem Komma", {
          text: "Nimm ein Komma",
          replacement: ",",
        }),
      };
    }
    if (operator === "%") {
      return {
        kind: "bad",
        operand: false,
        ...range(1),
        error: error(
          1,
          "syntax",
          "Prozente schreibst du als Dezimalzahl, zum Beispiel 0.19 für 19 %",
        ),
      };
    }
    const foreign = FOREIGN[operator];
    if (foreign) {
      const [meant, message] = foreign;
      return {
        kind: "operator",
        ...range(length),
        operator: meant,
        error: error(length, "syntax", message, {
          text: `Nimm „${meant}“`,
          replacement: meant,
        }),
      };
    }
    return {
      kind: "bad",
      operand: false,
      ...range(length),
      error: error(length, "syntax", FOREIGN_WORDS[operator]!),
    };
  }
  const { length } = String.fromCodePoint(source.codePointAt(start)!);
  return {
    kind: "bad",
    operand: false,
    ...range(length),
    error: error(
      length,
      "invalid_character",
      /[\p{Cc}\p{Cs}]/u.test(source.slice(start, start + length))
        ? "Dieses Zeichen gehört nicht in eine Formel"
        : `Das Zeichen „${source.slice(start, start + length)}“ gehört nicht in eine Formel`,
    ),
  };
}

/** Behind the closing sign, null when it is missing. */
function closingAt(
  source: string,
  start: number,
  close: string,
): number | null {
  for (let at = start + 1; at < source.length; at++) {
    const sign = source[at];
    if (sign === "\\") at++;
    else if (sign === close) return at + 1;
    else if (close === "}" && (sign === "{" || sign === "\n")) return null;
  }
  return null;
}

/** Other backslashes stay, because patterns are full of them. */
const unescapeText = (text: string) =>
  text.replace(/\\(["'\\nt])/g, (_, sign: string) =>
    sign === "n" ? "\n" : sign === "t" ? "\t" : sign,
  );

export const quoteText = (text: string) =>
  `"${text.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;

function splitName(content: string): NamePart[] {
  const parts: string[] = [];
  let part = "";
  for (let at = 0; at < content.length; at++) {
    const sign = content[at]!;
    if (sign === ".") {
      parts.push(part);
      part = "";
    } else {
      part += sign === "\\" ? sign + (content[++at] ?? "") : sign;
    }
  }
  parts.push(part);
  return parts.map((part) =>
    UUID.test(part.trim())
      ? { id: part.trim().slice(1).toLowerCase() }
      : { name: part.replace(/\\([{}.\\#])/g, "$1") },
  );
}

/** The other way round. Dots only need it when they would cut the name wrongly. */
export const escapeName = (name: string, dots: boolean) =>
  (UUID.test(name) ? "\\" : "") +
  name.replace(dots ? /[{}\\.]/g : /[{}\\]/g, "\\$&");
