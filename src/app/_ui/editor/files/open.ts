import type { Change } from "../change";
import { selectedImage } from "./image";
import { toolKey } from "../tool-state";

/** Opens the choice of a file, where the schema has one. */
export const openFilePicker: Change = (tr) => {
  if (!tr.doc.type.schema.nodes.file) return false;
  tr.setMeta(toolKey, { tool: "files" });
  return true;
};

/** Opens what can be said about the selected image. */
export const openImageSheet: Change = (tr) => {
  if (!selectedImage(tr)) return false;
  tr.setMeta(toolKey, { tool: "image" });
  return true;
};
