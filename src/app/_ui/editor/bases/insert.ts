import type { Editor } from "@tiptap/core";
import { createBlockId } from "@/lib/pages/format/ids";
import { insertObject } from "../files/insert";
import { leaveTool } from "../use-editor";

/** Closes the open sheet and puts the base where the cursor stands. */
export const insertBase = (editor: Editor, base: string, view?: string) =>
  insertOfBase(editor, "base", { base, view: view ?? null });

/** The same for a block of another type that stands for something of a base. */
export const insertOfBase = (
  editor: Editor,
  type: "base" | "form" | "button",
  attrs: Record<string, string | null>,
) =>
  leaveTool(editor, (tr) => {
    const block = tr.doc.type.schema.nodes[type]!;
    insertObject(
      tr,
      tr.selection.from,
      block.create({ id: createBlockId(), ...attrs }),
    );
    return true;
  });
