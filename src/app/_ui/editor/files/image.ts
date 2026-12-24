/** What the format lets an image say besides its file. */

import type { EditorState } from "@tiptap/pm/state";
import { nodesOf, selectedBlocks } from "../block-range";
import type { Change } from "../change";

export type ImageAttrs = {
  alt: string | null;
  caption: string | null;
  width: number | null;
  align: "center" | "right" | null;
};

/** The one selected block, if it is an image. */
export function selectedImage(state: Pick<EditorState, "doc" | "selection">) {
  const blocks = selectedBlocks(state);
  const [node, second] = blocks ? nodesOf(blocks) : [];
  return !second && node?.type.name === "image" ? node : null;
}

/** One line without control characters, or nothing. */
export const asLine = (value: string) =>
  value.replace(/\p{Cc}+/gu, " ").trim() || null;

/** All of them in one change, found by the ID, so that others may write meanwhile. */
export const setImage =
  (id: string, attrs: ImageAttrs): Change =>
  (tr) => {
    let at: number | undefined;
    tr.doc.descendants((node, pos) => {
      if (node.type.name === "image" && node.attrs.id === id) at = pos;
      return at === undefined && !node.isTextblock;
    });
    if (at === undefined) return false;
    for (const [name, value] of Object.entries(attrs)) {
      tr.setNodeAttribute(at, name, value);
    }
    return true;
  };
