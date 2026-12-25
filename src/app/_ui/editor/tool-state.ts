/** Which tool of the editor is open. The keyboard opens them here, their components show them. */

import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export type Tool =
  | "link"
  | "block"
  | "insert"
  | "format"
  | "files"
  | "image"
  | "board"
  | "base"
  | "app"
  | "chart"
  | "figure"
  | "newBase"
  | "form"
  | "button"
  | null;

export const toolKey = new PluginKey<Tool>("tool");

export const openTool = (state: EditorState): Tool =>
  toolKey.getState(state) ?? null;

export function setTool(view: EditorView, tool: Tool): boolean {
  if (openTool(view.state) !== tool) {
    view.dispatch(view.state.tr.setMeta(toolKey, { tool }));
  }
  return true;
}

export const toolPlugin = () =>
  new Plugin<Tool>({
    key: toolKey,
    state: {
      init: () => null,
      apply(tr, tool) {
        const meta = tr.getMeta(toolKey) as { tool: Tool } | undefined;
        return meta ? meta.tool : tool;
      },
    },
  });
