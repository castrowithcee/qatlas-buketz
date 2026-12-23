import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { applyChange, type Change } from "./change";
import { setTool } from "./tool-state";

/** A value of the editor as it is now. It has to stay the same one as long as it says the same. */
export function useEditorValue<T>(
  editor: Editor,
  read: (state: EditorState) => T,
): T {
  return useSyncExternalStore(
    (listener) => {
      editor.on("transaction", listener);
      return () => void editor.off("transaction", listener);
    },
    () => read(editor.state),
  );
}

/** Closes the open tool, does what was chosen in it, and goes on in the text. */
export function leaveTool({ view }: Editor, change?: Change) {
  // As long as a sheet is open, nothing outside of it takes the focus. An on-screen keyboard only opens at once.
  flushSync(() => setTool(view, null));
  if (change) applyChange(view, change);
  view.focus();
}
