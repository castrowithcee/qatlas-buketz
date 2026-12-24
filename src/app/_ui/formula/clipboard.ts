import { Plugin, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { textSlice, toText } from "./document";
import { applyStep, formulaState } from "./state";

/** A selection as text, with the fields as a person would write them. */
export function selectedText(state: EditorState): string {
  const { written } = formulaState(state).analysis;
  const { from, to } = state.selection;
  return written.text.slice(toText(written, from), toText(written, to));
}

function take(view: EditorView, event: ClipboardEvent): boolean {
  const { state } = view;
  if (state.selection.empty || !event.clipboardData) return false;
  event.preventDefault();
  event.clipboardData.clearData();
  event.clipboardData.setData("text/plain", selectedText(state));
  if (event.type === "cut") applyStep(view, view.state.tr.deleteSelection());
  return true;
}

/** Only text goes out and comes in. The names of fields in it become chips like those that are typed. */
export const formulaClipboard = () =>
  new Plugin({
    props: {
      clipboardTextSerializer: (_, view) => selectedText(view.state),
      handleDOMEvents: { copy: take, cut: take },
      handlePaste(view, event, slice) {
        const text =
          event.clipboardData?.getData("text/plain") ||
          slice.content.textBetween(0, slice.content.size, "\n");
        const { state } = view;
        if (text) {
          const added = textSlice(state.schema, text);
          applyStep(view, state.tr.replaceSelection(added));
        }
        return true;
      },
    },
  });
