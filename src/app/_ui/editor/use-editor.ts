import { useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";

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
