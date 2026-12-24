import type { Node } from "@tiptap/pm/model";
import type { Transform } from "@tiptap/pm/transform";
import {
  checkFormula,
  formulaPieces,
  showFormula,
  type CheckedFormula,
  type FormulaPiece,
  type FormulaPlace,
} from "@/lib/formulas";
import { tokenize } from "@/lib/formulas/lexer";
import {
  idsIn,
  spanAtText,
  storedPath,
  toDocument,
  writeText,
  type FieldPath,
  type Written,
} from "./document";

/** What a formula says, for everything that shows or uses it. Made once for each change. */
export type Analysis = {
  place: FormulaPlace;
  /** The formula with the names of its fields. All ranges are about this text. */
  written: Written;
  pieces: FormulaPiece[];
  checked: CheckedFormula;
};

const names = new WeakMap<FormulaPlace, Map<string, string>>();

/** A field as a person would write it, by its id where the name leads to another one. */
function nameOf(place: FormulaPlace, path: FieldPath, isStep: boolean) {
  let known = names.get(place);
  if (!known) names.set(place, (known = new Map()));
  const stored = storedPath(path);
  const key = `${isStep}${stored}`;
  let name = known.get(key);
  if (name === undefined) {
    // Behind a dot the table is the one that stands before it.
    const tableId = isStep && place.schema.field(path[0]!)?.tableId;
    name = showFormula(stored, tableId ? { ...place, tableId } : place);
    known.set(key, name);
  }
  return name;
}

const idsOf = (piece: FormulaPiece) =>
  piece.kind === "field" ? piece.path.map(({ fieldId }) => fieldId) : [];

const isWrittenBy = ({ start }: FormulaPiece, written: Written) =>
  spanAtText(written, start).path === null;

export const formulaText = (doc: Node, place: FormulaPlace) =>
  writeText(doc, (path, isStep) => nameOf(place, path, isStep));

export function analyse(
  doc: Node,
  place: FormulaPlace,
  before?: Analysis,
): Analysis {
  const read = (written: Written): Analysis =>
    before?.place === place && before.written.text === written.text
      ? { ...before, written }
      : {
          place,
          written,
          pieces: formulaPieces(written.text, place),
          checked: checkFormula(written.text, place),
        };
  const analysis = read(formulaText(doc, place));
  if (!analysis.checked.ok) return analysis;
  // Behind something else than before a name can lead to another field, but a chip stays its field.
  const { pieces, written } = analysis;
  const found = new Map<number, string[]>();
  for (const piece of pieces) {
    const { start, path } = spanAtText(written, piece.start);
    if (path && piece.kind !== "text") {
      found.set(start, [...(found.get(start) ?? []), ...idsOf(piece)]);
    }
  }
  const wrong = new Set(
    written.spans.flatMap(({ start, path }, index) =>
      path && found.has(start) && found.get(start)!.join() !== path.join()
        ? [index]
        : [],
    ),
  );
  if (wrong.size === 0) return analysis;
  let index = -1;
  const fields = written.spans.flatMap(({ path }, at) => (path ? [at] : []));
  return read(
    writeText(doc, (path, isStep) =>
      wrong.has(fields[++index]!)
        ? storedPath(path)
        : nameOf(place, path, isStep),
    ),
  );
}

/** Whether a piece that names a field in the text surely means that one, also in a broken formula. */
function isSure(piece: FormulaPiece, { place, written, checked }: Analysis) {
  const ids = idsOf(piece);
  if (ids.length === 0) return false;
  const isStep = written.text.slice(0, piece.start).trimEnd().endsWith(".");
  // Without a whole formula a name behind a dot is looked for in the wrong table.
  return (
    !isStep ||
    checked.ok ||
    place.schema.field(ids[0]!)?.tableId !== place.tableId
  );
}

/** A field that is written out in the text and can become a chip. */
export type Mention = { from: number; to: number; path: FieldPath };

export function mentionsIn(analysis: Analysis): Mention[] {
  const { written, pieces } = analysis;
  return pieces.flatMap((piece) => {
    if (
      piece.kind !== "field" ||
      written.text[piece.start] !== "{" ||
      !isWrittenBy(piece, written)
    ) {
      return [];
    }
    const [token] = tokenize(written.text.slice(piece.start, piece.end));
    const path =
      idsIn(token!) ?? (isSure(piece, analysis) ? idsOf(piece) : null);
    return path ? [{ ...toDocument(written, piece), path }] : [];
  });
}

/**
 * Keeps what the text means where the fields have changed: a name that leads elsewhere by now
 * becomes the field it was, and a truth value does not become a field of that name.
 */
export function keepMeaning(tr: Transform, before: Analysis, after: Analysis) {
  const typed = ({ pieces, written }: Analysis) =>
    pieces.filter((piece) => isWrittenBy(piece, written));
  const now = typed(after);
  const { schema } = tr.doc.type;
  const mapFrom = tr.steps.length;
  for (const [index, piece] of typed(before).entries()) {
    const next = now[index];
    if (!next) continue;
    const { from, to } = toDocument(before.written, piece);
    const at = tr.mapping.slice(mapFrom);
    if (piece.kind === "boolean" && next.kind === "field") {
      const word = before.written.text.slice(piece.start, piece.end);
      const isTrue = /^(true|wahr|ja)$/i.test(word);
      const text = schema.text(isTrue ? "TRUE()" : "FALSE()");
      tr.replaceWith(at.map(from), at.map(to), text);
    } else if (
      piece.kind === "field" &&
      isSure(piece, before) &&
      idsOf(piece).join() !== idsOf(next).join()
    ) {
      const field = schema.nodes.field!.create({ path: idsOf(piece) });
      tr.replaceWith(at.map(from), at.map(to), field);
    }
  }
}
