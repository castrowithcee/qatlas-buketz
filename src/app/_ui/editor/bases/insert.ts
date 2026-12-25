import type { Editor } from "@tiptap/core";
import { createBlockId } from "@/lib/pages/format/ids";
import { insertObject } from "../files/insert";
import { leaveTool } from "../use-editor";

/** Closes the open sheet and puts the base where the cursor stands. */
export const insertBase = (editor: Editor, base: string, view?: string) =>
  leaveTool(editor, (tr) => {
    const type = tr.doc.type.schema.nodes.base!;
    insertObject(
      tr,
      tr.selection.from,
      type.create({ id: createBlockId(), base, view: view ?? null }),
    );
    return true;
  });
