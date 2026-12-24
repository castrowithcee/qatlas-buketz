import type { Schema } from "@tiptap/pm/model";
import type { Change } from "../change";
import { selectedImage } from "./image";
import { toolKey } from "../tool-state";

/** Those of editors where files can be attached. The others do not offer it. */
export const attaching = new WeakSet<Schema>();

/** Opens the choice of a file. */
export const openFilePicker: Change = (tr) => {
  const { schema } = tr.doc.type;
  if (!schema.nodes.file || !attaching.has(schema)) return false;
  tr.setMeta(toolKey, { tool: "files" });
  return true;
};

/** Opens what can be said about the selected image. */
export const openImageSheet: Change = (tr) => {
  if (!selectedImage(tr)) return false;
  tr.setMeta(toolKey, { tool: "image" });
  return true;
};
