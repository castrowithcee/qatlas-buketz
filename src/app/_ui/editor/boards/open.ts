import { Extension } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { Change } from "../change";
import { toolKey } from "../tool-state";

/** Those of editors that can embed a board. The others do not offer it. */
const able = new WeakSet<Schema>();

export const embedding = Extension.create({
  name: "embedding",
  addProseMirrorPlugins() {
    able.add(this.editor.schema);
    return [];
  },
});

/** Opens the choice of a board. */
export const openBoardPicker: Change = (tr) => {
  const { schema } = tr.doc.type;
  if (!schema.nodes.board || !able.has(schema)) return false;
  tr.setMeta(toolKey, { tool: "board" });
  return true;
};
