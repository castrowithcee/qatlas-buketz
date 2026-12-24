import type { Checked } from "./check";
import type { Range } from "./errors";
import { findFunction } from "./functions";
import type { Token } from "./lexer";
import type { FormulaField, FormulaSchema } from "./schema";
import { fold } from "./values";

/** What the editor marks in a formula, right or wrong. */

/** One field of a path. A hidden one has neither name nor type. */
export type FieldPiece = {
  fieldId: string;
  name: string | null;
  type: FormulaField["type"] | null;
  state: "present" | "hidden" | "deleted";
};

export type FormulaPiece = Range &
  (
    | {
        kind: "field";
        /** The way to it, itself the last one. Empty when the name leads nowhere. */
        path: FieldPiece[];
        problem?: "missing" | "ambiguous";
      }
    /** Known tells whether there is one. */
    | { kind: "function"; name: string; known: boolean }
    | {
        kind: "bracket";
        /** 0 for the outermost. */
        depth: number;
        /** Where the other one starts, null when it is missing. */
        partner: number | null;
      }
    | {
        kind:
          | "variable"
          | "boolean"
          | "text"
          | "number"
          | "operator"
          | "comma"
          | "dot"
          | "space"
          | "bad";
      }
  );

export function toPieces(
  source: string,
  { tokens, references, root }: Checked,
  schema: FormulaSchema,
  tableId: string,
): FormulaPiece[] {
  if (tokens.length === 0) {
    // Too long to be read.
    return source === "" ? [] : [{ kind: "bad", start: 0, end: source.length }];
  }
  const known = new Map(
    references.map((reference) => [reference.start, reference]),
  );
  const variables = new Set(["current", "aktuell", "index"]);
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "name" && nextKind(tokens, index) === "comma") {
      variables.add(fold(token.name));
    }
  }
  /** Without a whole formula the names have to speak for themselves. */
  const guess = (parts: Parameters<FormulaSchema["resolve"]>[1]) => {
    const found = root ? [] : schema.resolve(tableId, parts);
    return Array.isArray(found) ? found.map(toFieldPiece) : [];
  };

  const open: number[] = [];
  const pieces: FormulaPiece[] = [];
  for (const [index, token] of tokens.entries()) {
    const { start, end } = token;
    const reference = known.get(start);
    if (token.error) {
      pieces.push({ kind: "bad", start, end });
    } else if (token.kind === "open") {
      open.push(pieces.length);
      const depth = open.length - 1;
      pieces.push({ kind: "bracket", start, end, depth, partner: null });
    } else if (token.kind === "close") {
      const partner = pieces[open.pop() ?? -1];
      if (partner?.kind === "bracket") partner.partner = start;
      pieces.push({
        kind: "bracket",
        start,
        end,
        depth: open.length,
        partner: partner?.start ?? null,
      });
    } else if (reference?.kind === "field") {
      const { fields, problem } = reference;
      const path = fields.map(toFieldPiece);
      pieces.push({
        kind: "field",
        start,
        end,
        path,
        ...(problem && { problem }),
      });
    } else if (reference) {
      pieces.push({ kind: reference.kind, start, end });
    } else if (token.kind === "field") {
      pieces.push({ kind: "field", start, end, path: guess(token.parts) });
    } else if (token.kind === "name") {
      const { name } = token;
      if (nextKind(tokens, index) === "open") {
        const isKnown =
          findFunction(name) !== undefined || /^(true|false)$/i.test(name);
        pieces.push({ kind: "function", start, end, name, known: isKnown });
        continue;
      }
      const path = guess([{ name }]);
      pieces.push(
        path.length > 0
          ? { kind: "field", start, end, path }
          : {
              kind: !root && variables.has(fold(name)) ? "variable" : "bad",
              start,
              end,
            },
      );
    } else {
      pieces.push({ kind: token.kind, start, end });
    }
  }
  return pieces;
}

function nextKind(tokens: Token[], index: number): Token["kind"] | undefined {
  const next = tokens[index + 1];
  return (next?.kind === "space" ? tokens[index + 2] : next)?.kind;
}

const toFieldPiece = ({
  id,
  name,
  type,
  state = "present",
}: FormulaField): FieldPiece =>
  state === "hidden"
    ? { fieldId: id, name: null, type: null, state }
    : { fieldId: id, name: name || null, type, state };
