import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { FORMULA_FUNCTIONS } from "@/lib/formulas";
import { textSlice, toDocument, toText, type FieldPath } from "./document";
import { applyStep, formulaState } from "./state";

/** What a list of suggestions needs to know, and how it writes what was chosen. */

/** Where somebody writes. Null when something is selected. */
export function cursorIn(state: EditorState): {
  /** In the text of the analysis. */
  at: number;
  /** Everything in front of it. Fields are written as {Name}. */
  before: string;
  /** Whether it is in a text in quotes, also one that is not closed yet. */
  isInText: boolean;
} | null {
  if (!state.selection.empty) return null;
  const { written, pieces } = formulaState(state).analysis;
  const { text } = written;
  const at = toText(written, state.selection.from);
  const isInText = pieces.some(
    ({ kind, start, end }) =>
      (kind === "text" && start < at && at < end) ||
      (kind === "bad" && start < at && at <= end && /["']/.test(text[start]!)),
  );
  return { at, before: text.slice(0, at), isInText };
}

type Options = {
  /** How many characters in front of the cursor it takes the place of. */
  replace?: number;
};

/** The selection with what is replaced, and the character behind it. */
function target({ selection, doc }: EditorState, { replace = 0 }: Options) {
  const { from, to } = selection;
  const signAt = (pos: number) =>
    pos >= 0 && pos < doc.content.size ? doc.textBetween(pos, pos + 1) : "";
  const start = from - replace;
  const { nodeBefore } = doc.resolve(start);
  // Two values that touch each other would read as one.
  const needsSpace =
    replace === 0 &&
    (nodeBefore?.isText
      ? /[\p{L}\p{N})"]$/u.test(nodeBefore.text!)
      : nodeBefore !== null);
  return {
    start,
    from,
    to,
    needsSpace,
    first: signAt(start),
    next: signAt(to),
  };
}

/** Text such as the name of a variable. */
export function insertText(
  view: EditorView,
  text: string,
  options: Options = {},
) {
  const { start, to, needsSpace } = target(view.state, options);
  applyStep(
    view,
    view.state.tr.insertText(needsSpace ? ` ${text}` : text, start, to),
  );
  view.focus();
}

/** A function with its brackets. The cursor goes between them, and what is selected as well. */
export function insertFunction(
  view: EditorView,
  name: string,
  options: Options = {},
) {
  const { start, from, to, next } = target(view.state, options);
  const { tr } = view.state;
  const hasBracket = from === to && next === "(";
  const takesNothing = FORMULA_FUNCTIONS.some(
    (it) => it.name === name && it.syntax === `${name}()`,
  );
  if (!hasBracket) tr.insertText(")", to);
  const added = hasBracket ? name : `${name}(`;
  tr.insertText(added, start, from);
  const isBehind = hasBracket || takesNothing;
  const end = to + added.length - (from - start) + (isBehind ? 1 : 0);
  tr.setSelection(TextSelection.create(tr.doc, end));
  applyStep(view, tr);
  view.focus();
}

/** A field, by the ids that lead to it. */
export function insertField(
  view: EditorView,
  path: FieldPath,
  options: Options = {},
) {
  const { start, to, needsSpace, first, next } = target(view.state, options);
  const { tr, schema } = view.state;
  // The brace that somebody has already closed.
  const end = options.replace && first === "{" && next === "}" ? to + 1 : to;
  tr.replaceWith(start, end, [
    ...(needsSpace ? [schema.text(" ")] : []),
    schema.nodes.field!.create({ path }),
  ]);
  applyStep(view, tr);
  view.focus();
}

/** Other text in place of a stretch of the formula, such as one that mends an error. */
export function replaceRange(
  view: EditorView,
  range: { start: number; end: number },
  text: string,
) {
  const { written } = formulaState(view.state).analysis;
  const { from, to } = toDocument(written, range);
  const { tr, schema } = view.state;
  tr.replace(from, to, textSlice(schema, text));
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(to)));
  applyStep(view, tr);
  view.focus();
}

/** A bracket that is closed already is stepped over, because a phone has no arrow keys. */
export function typeOver(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  const { state } = view;
  if (text !== ")" || from !== to) return false;
  if (target(state, {}).next !== ")" || cursorIn(state)?.isInText) return false;
  const isOpen = formulaState(state).analysis.pieces.some(
    (piece) => piece.kind === "bracket" && piece.partner === null,
  );
  if (isOpen) return false;
  const next = TextSelection.create(state.doc, to + 1);
  view.dispatch(state.tr.setSelection(next).scrollIntoView());
  return true;
}
