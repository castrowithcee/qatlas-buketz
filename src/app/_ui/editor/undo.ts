import { Extension, type Command } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { redo, undo, yUndoPluginKey } from "@tiptap/y-tiptap";
import {
  addedTargets,
  HIDDEN_NOTE,
  hiddenOf,
  placeholderFor,
} from "./hidden-targets";
import type { PageTitles } from "./titles";

const stackOf = (state: EditorState, name: "undo" | "redo") =>
  yUndoPluginKey.getState(state)?.undoManager[`${name}Stack`] ?? [];

export const canUndo = (state: EditorState) =>
  stackOf(state, "undo").length > 0;
export const canRedo = (state: EditorState) =>
  stackOf(state, "redo").length > 0;

/**
 * Undo and redo as they are, but what they bring back and the author does not see becomes a placeholder at once, in
 * the same message to the service.
 */
export const SafeUndo = Extension.create<{
  titles: PageTitles;
  onNotice: (message: string) => void;
}>({
  name: "safeUndo",
  // Behind Collaboration, whose commands these replace.
  priority: 500,
  addCommands() {
    const { titles, onNotice } = this.options;
    const step =
      (name: "undo" | "redo") =>
      (): Command =>
      ({ tr, view, dispatch }) => {
        tr.setMeta("preventDispatch", true);
        if (stackOf(view.state, name).length === 0) return false;
        if (!dispatch) return true;
        const { doc } = view.state;
        (name === "undo" ? undo : redo)(view.state);
        const { state } = view;
        const hidden = hiddenOf(addedTargets(state.doc.content, doc), titles);
        if (hidden.size === 0) return true;
        const found: [pos: number, node: Node, instead: Node][] = [];
        state.doc.descendants((node, pos) => {
          const instead = placeholderFor(node, hidden);
          if (instead) found.push([pos, node, instead]);
        });
        const fix = state.tr.setMeta("addToHistory", false);
        for (const [pos, node, instead] of found.reverse()) {
          fix.replaceWith(pos, pos + node.nodeSize, instead);
        }
        view.dispatch(fix);
        onNotice(HIDDEN_NOTE);
        return true;
      };
    return { undo: step("undo"), redo: step("redo") };
  },
});
