import type { Node } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  MAX_FORMULA_LENGTH,
  type FormulaError,
  type FormulaPiece,
  type FormulaPlace,
} from "@/lib/formulas";
import {
  analyse,
  formulaText,
  keepMeaning,
  mentionsIn,
  type Analysis,
} from "./analysis";
import { chipLook, type ChipLook } from "./chip";
import { spanAtText, toDocument, toText } from "./document";

export type FormulaState = {
  analysis: Analysis;
  /** Of the check, or else those that were found elsewhere. */
  errors: FormulaError[];
  decorations: DecorationSet;
  /** As it was opened, to be given back as it was. */
  opened: { doc: Node; stored: string };
};

const key = new PluginKey<FormulaState>("formula");
type Message = { place?: FormulaPlace; errors?: FormulaError[] };

export const formulaState = (state: EditorState) => key.getState(state)!;

/** To be stored, null as long as there are errors. */
export function storedFormula(state: EditorState): string | null {
  const { analysis, opened } = formulaState(state);
  if (!analysis.checked.ok) return null;
  return state.doc.eq(opened.doc)
    ? opened.stored
    : analysis.checked.formula.stored;
}

/** Dispatches a change that is a step of its own for undo. */
export function applyStep(view: EditorView, tr: Transaction) {
  view.dispatch(closeHistory(tr).setMeta("step", true).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
}

/** Behind the last change that a composition makes when it ends. */
function afterComposition(view: EditorView, action: () => void) {
  setTimeout(() => {
    if (!view.isDestroyed) action();
  }, 50);
}

/** Now, or once the composition is over, because another look of its text would end it. */
function whenComposed(view: EditorView, action: () => void) {
  if (!view.composing) return action();
  const listen = () => afterComposition(view, () => whenComposed(view, action));
  view.dom.addEventListener("compositionend", listen, { once: true });
}

/** Other fields, or other names of them. */
export const setPlace = (view: EditorView, place: FormulaPlace) =>
  whenComposed(view, () => {
    const { analysis } = formulaState(view.state);
    if (place === analysis.place) return;
    const { tr } = view.state;
    keepMeaning(tr, analysis, analyse(tr.doc, place));
    view.dispatch(tr.setMeta(key, { place }).setMeta("addToHistory", false));
  });

/** Errors that the check does not know, about the text of now. They go with the next change. */
export function setErrors(view: EditorView, errors: FormulaError[]) {
  const { text } = formulaState(view.state).analysis.written;
  whenComposed(view, () => {
    if (formulaState(view.state).analysis.written.text !== text) return;
    view.dispatch(view.state.tr.setMeta(key, { errors } satisfies Message));
  });
}

/** How a part of a formula is shown. */
export const classOf = (piece: FormulaPiece): string | null => {
  switch (piece.kind) {
    case "bracket":
      return `formula-bracket-${piece.depth % 3}`;
    case "boolean":
      return "formula-number";
    case "text":
      return "formula-string";
    case "comma":
    case "dot":
      return "formula-operator";
    case "space":
    case "bad":
      return null;
    default:
      return `formula-${piece.kind}`;
  }
};

/** Browsers only take a cursor next to a chip where something can hold it. */
function cursorPlace() {
  const image = document.createElement("img");
  image.className = "ProseMirror-separator";
  image.alt = "";
  return image;
}
/**
 * They do not draw it there, so the chip next to it does. An element of its own would take in what is
 * typed in WebKit.
 */
function drawnCursor({ selection: { from, $from } }: EditorState) {
  const isBehind = $from.nodeBefore !== null;
  const chip = isBehind ? from - 1 : from;
  return Decoration.node(chip, chip + 1, {
    class: isBehind ? "formula-cursor-behind" : "formula-cursor-before",
  });
}
const needsCursor = ({ selection: { empty, $from } }: EditorState) =>
  empty &&
  ($from.nodeBefore ?? $from.nodeAfter) !== null &&
  !$from.nodeBefore?.isText &&
  !$from.nodeAfter?.isText;
function errorPlace() {
  const mark = document.createElement("span");
  mark.className = "formula-error";
  mark.textContent = "\u2002";
  return mark;
}

function decorate(
  doc: Node,
  { place, written, pieces }: Analysis,
  errors: FormulaError[],
  placeholder: string,
): DecorationSet {
  const { text, spans } = written;
  const decorations: Decoration[] = [];
  if (text === "") {
    const look = { "data-placeholder": placeholder };
    decorations.push(Decoration.node(0, doc.content.size, look));
  }
  const inside = new Set<number>();
  for (const piece of pieces) {
    if (piece.kind === "text") {
      for (const { start, end, path } of spans) {
        if (path && piece.start < start && end <= piece.end) {
          inside.add(start);
        }
      }
    }
    const look = classOf(piece);
    if (!look || spanAtText(written, piece.start).path) continue;
    const { from, to } = toDocument(written, piece);
    decorations.push(Decoration.inline(from, to, { class: look }));
  }
  const shown = text.trim() === "" ? [] : errors;
  for (const error of shown) {
    if (text.slice(error.start, error.end).trim() === "") {
      const start = Math.min(error.start, text.length);
      const { from } = toDocument(written, { start, end: start });
      decorations.push(
        Decoration.widget(from, errorPlace, { side: 1, key: "error" }),
      );
      continue;
    }
    const { from, to } = toDocument(written, error);
    decorations.push(Decoration.inline(from, to, { class: "formula-error" }));
  }
  for (const { start, end, pos, path } of spans) {
    if (!path) continue;
    const isWrong = shown.some((it) => it.start < end && it.end > start);
    const look: ChipLook = inside.has(start)
      ? { label: text.slice(start, end), icon: null, state: "text" }
      : chipLook(place, path, isWrong);
    decorations.push(Decoration.node(pos, pos + 1, {}, look));
    if (!doc.resolve(pos).nodeBefore?.isText) {
      decorations.push(
        Decoration.widget(pos, cursorPlace, {
          side: 1,
          raw: true,
          key: "cursor",
        }),
      );
    }
  }
  return DecorationSet.create(doc, decorations);
}

/** The bracket at the cursor and the one that belongs to it. The one before the cursor goes first. */
function matchingBrackets(state: EditorState): Decoration[] {
  const { selection } = state;
  if (!selection.empty) return [];
  const { written, pieces } = formulaState(state).analysis;
  const at = toText(written, selection.from);
  const near = pieces.filter(
    (piece) =>
      piece.kind === "bracket" && (piece.end === at || piece.start === at),
  );
  const [bracket] = near;
  if (bracket?.kind !== "bracket" || bracket.partner === null) return [];
  return [bracket.start, bracket.partner].map((start) => {
    const { from, to } = toDocument(written, { start, end: start + 1 });
    return Decoration.inline(from, to, { class: "formula-match" });
  });
}

/** Also when it is done again. */
export const isUndo = (tr: Transaction) => tr.getMeta("history$") !== undefined;

/** Keeps what the formula says next to its document, shows it, and turns names in braces into chips. */
export function formulaPlugin({
  stored,
  place,
  placeholder,
  onRefused,
}: {
  stored: string;
  place: FormulaPlace;
  placeholder: string;
  /** The change would make the formula too long and is not made. */
  onRefused: () => void;
}) {
  const stateOf = (
    doc: Node,
    analysis: Analysis,
    opened: FormulaState["opened"],
    more: FormulaError[] = [],
  ): FormulaState => {
    const { checked } = analysis;
    const errors = checked.ok ? more : checked.errors;
    const decorations = decorate(doc, analysis, errors, placeholder);
    return { analysis, errors, decorations, opened };
  };
  return new Plugin<FormulaState>({
    key,
    state: {
      init: (_, { doc }) => stateOf(doc, analyse(doc, place), { doc, stored }),
      apply(tr, before) {
        const message = tr.getMeta(key) as Message | undefined;
        if (!tr.docChanged && !message) return before;
        const analysis =
          tr.docChanged || message?.place
            ? analyse(
                tr.doc,
                message?.place ?? before.analysis.place,
                before.analysis,
              )
            : before.analysis;
        // Another look of the text that is being composed would end the composition.
        if (tr.getMeta("composition") !== undefined) {
          const { checked } = analysis;
          return {
            ...before,
            analysis,
            errors: checked.ok ? [] : checked.errors,
            decorations: before.decorations.map(tr.mapping, tr.doc),
          };
        }
        const errors =
          message?.errors ?? (tr.docChanged ? undefined : before.errors);
        return stateOf(tr.doc, analysis, before.opened, errors);
      },
    },
    filterTransaction(tr, state) {
      const isFree = isUndo(tr) || tr.getMeta("addToHistory") === false;
      if (!tr.docChanged || isFree) return true;
      const { analysis } = formulaState(state);
      const { length } = formulaText(tr.doc, analysis.place).text;
      const isAllowed =
        length <= MAX_FORMULA_LENGTH || length <= analysis.written.text.length;
      if (!isAllowed) onRefused();
      return isAllowed;
    },
    appendTransaction(transactions, before, state) {
      if (transactions.some((tr) => isUndo(tr) || tr.getMeta("composition"))) {
        return null;
      }
      const isChanged = transactions.some(
        (tr) => tr.docChanged || tr.getMeta(key)?.place,
      );
      const { from, empty } = state.selection;
      if (!isChanged && state.selection.eq(before.selection)) return null;
      const isInside = (at: number, mention: { from: number; to: number }) =>
        at > mention.from && at < mention.to;
      const mentions = mentionsIn(formulaState(state).analysis).filter(
        (mention) =>
          !(empty && isInside(from, mention)) &&
          // What undo has taken back stays until something else is written.
          (isChanged || isInside(before.selection.from, mention)),
      );
      if (mentions.length === 0) return null;
      const { tr, schema } = state;
      for (const { from, to, path } of mentions.reverse()) {
        tr.replaceWith(from, to, schema.nodes.field!.create({ path }));
      }
      // What was typed can be taken back as text, what was pasted goes as a whole.
      return transactions.some((it) => it.getMeta("step"))
        ? tr
        : closeHistory(tr);
    },
    props: {
      decorations(state) {
        const { decorations } = formulaState(state);
        return decorations.add(state.doc, [
          ...matchingBrackets(state),
          ...(needsCursor(state) ? [drawnCursor(state)] : []),
        ]);
      },
      attributes(state): Record<string, string> {
        const { errors, analysis } = formulaState(state);
        const isWrong = errors.length > 0 && analysis.written.text.trim();
        return {
          "aria-invalid": isWrong ? "true" : "false",
          ...(needsCursor(state) && { class: "formula-cursor-drawn" }),
        };
      },
      handleDOMEvents: {
        compositionend(view) {
          afterComposition(view, () => {
            if (view.composing) return;
            const { place } = formulaState(view.state).analysis;
            view.dispatch(view.state.tr.setMeta(key, { place }));
          });
          return false;
        },
      },
    },
  });
}
