import type { Change } from "../change";
import { toolKey } from "../tool-state";

/** Opens the choice of a file, where the schema has one. */
export const openFilePicker: Change = (tr) => {
  if (!tr.doc.type.schema.nodes.file) return false;
  tr.setMeta(toolKey, { tool: "files" });
  return true;
};
