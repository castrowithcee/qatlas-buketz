import { Extension } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { Change } from "../change";
import { toolKey } from "../tool-state";

/** Those of editors that can embed a board or base. The others do not offer it. */
const able = new WeakSet<Schema>();

export const embedding = Extension.create({
  name: "embedding",
  addProseMirrorPlugins() {
    able.add(this.editor.schema);
    return [];
  },
});

const openPicker =
  (tool: "board" | "base"): Change =>
  (tr) => {
    const { schema } = tr.doc.type;
    if (!schema.nodes[tool] || !able.has(schema)) return false;
    tr.setMeta(toolKey, { tool });
    return true;
  };
/** Opens the choice of a board. */
export const openBoardPicker = openPicker("board");
/** The same for a base. */
export const openBasePicker = openPicker("base");
