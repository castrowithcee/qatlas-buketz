import { Extension } from "@tiptap/core";
import {
  Plugin,
  Selection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

/**
 * One action of the author. It works on the document and selection of the transaction, so actions can be combined.
 * False: it is not possible here, and the transaction must not be used.
 */
export type Change = (tr: Transaction) => boolean;

const STEP = "pageStep";
const BREAK = "pageBreak";

/** A step of its own for undo, however close to it something else is written. */
export const asStep = (
  tr: Transaction,
  part: "all" | "start" | "end" = "all",
) => tr.setMeta(STEP, part);

/**
 * The shared document only sees how the page was before and after a change, and guesses the way between. With a break
 * it sees the page as it is here, too. For undo it stays one step.
 */
export const breakHere = (tr: Transaction) =>
  tr.setMeta(BREAK, tr.steps.length);

export const canChange = (state: EditorState, change: Change): boolean =>
  change(state.tr);

/** Makes the change and shows where it left the cursor. The focus stays where it is. */
export function applyChange(view: EditorView, change: Change): boolean {
  const { tr } = view.state;
  if (!view.editable || !change(tr)) return false;
  const half = tr.getMeta(BREAK) as number | undefined;
  if (half === undefined) {
    view.dispatch(asStep(tr).scrollIntoView());
    return true;
  }
  const start = view.state.tr;
  for (const step of tr.steps.slice(0, half)) start.step(step);
  view.dispatch(asStep(start, "start"));
  // Refused, and the author knows.
  if (view.state.doc === tr.before) return true;
  const end = view.state.tr;
  for (const step of tr.steps.slice(half)) end.step(step);
  end.setSelection(Selection.fromJSON(end.doc, tr.selection.toJSON()));
  view.dispatch(asStep(end, "end").scrollIntoView());
  return true;
}

/** Undo takes back each action as one step, apart from what was written before and after it. */
export const UndoSteps = Extension.create({
  name: "undoSteps",
  addProseMirrorPlugins() {
    const separate = (state: EditorState) =>
      yUndoPluginKey.getState(state)?.undoManager.stopCapturing();
    let isStep = false;
    return [
      new Plugin({
        filterTransaction(tr, state) {
          const event = tr.getMeta("uiEvent");
          const step = tr.getMeta(STEP);
          if (
            tr.docChanged &&
            (step || ["paste", "drop", "cut"].includes(event))
          ) {
            if (step !== "end") separate(state);
            isStep = step !== "start";
          }
          return true;
        },
        view: () => ({
          update({ state }) {
            if (isStep) separate(state);
            isStep = false;
          },
        }),
      }),
    ];
  },
});
