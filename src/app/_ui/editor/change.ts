import { Extension } from "@tiptap/core";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

/**
 * One action of the author. It works on the document and selection of the transaction, so actions can be combined.
 * False: it is not possible here, and the transaction must not be used.
 */
export type Change = (tr: Transaction) => boolean;

const STEP = "pageStep";

/** A step of its own for undo, however close to it something else is written. */
export const asStep = (tr: Transaction) => tr.setMeta(STEP, true);

export const canChange = (state: EditorState, change: Change): boolean =>
  change(state.tr);

/** Makes the change and shows where it left the cursor. The focus stays where it is. */
export function applyChange(view: EditorView, change: Change): boolean {
  const { tr } = view.state;
  if (!view.editable || !change(tr)) return false;
  view.dispatch(asStep(tr).scrollIntoView());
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
          if (
            tr.docChanged &&
            (tr.getMeta(STEP) || ["paste", "drop", "cut"].includes(event))
          ) {
            separate(state);
            isStep = true;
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
