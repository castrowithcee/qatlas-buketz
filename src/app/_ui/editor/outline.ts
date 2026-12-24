/** The headings of the text as it is being written, and the way of the cursor to them. */

import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { Heading } from "@/lib/pages/format/html";

/** What an object among the text shows as long as its title is not known. */
const LOADING = "…";

/** The same ones with the same text as in the HTML of the page. `isLoading`: a title in one of them is still missing. */
export function headingsOf({ state, view }: Editor) {
  const headings = new Map<string, Heading>();
  let isLoading = false;
  state.doc.descendants((node, pos) => {
    const { id, level } = node.attrs;
    // Twice until the service has mended it: the address leads to the first one.
    if (node.type.name === "heading" && id && !headings.has(id)) {
      let text = "";
      node.forEach((child, offset) => {
        const shown = child.isText
          ? child.text!
          : (view.nodeDOM(pos + 1 + offset)?.textContent ?? "");
        if (!child.isText && shown === LOADING) isLoading = true;
        text += shown;
      });
      text = text.trim();
      if (text) headings.set(id, { id: `block-${id}`, level, text });
    }
    return !node.isTextblock && !node.isAtom;
  });
  return { headings: [...headings.values()], isLoading };
}

/** Puts the cursor in front of a heading, which opens the sections around it. False: the text cannot take the focus. */
export function putCursor(editor: Editor, target: string): boolean {
  const { state, view } = editor;
  let at: number | undefined;
  state.doc.descendants((node, pos) => {
    if (at === undefined && `block-${node.attrs.id}` === target) at = pos;
    return at === undefined && !node.isTextblock;
  });
  if (at === undefined) return false;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at + 1)));
  if (!view.editable) return false;
  // The on-screen keyboard would cover what somebody wants to read.
  if (!window.matchMedia("(pointer: coarse)").matches) view.focus();
  return true;
}
