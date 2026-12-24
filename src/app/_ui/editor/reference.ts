/** A reference to a page, task or project that is named in the text, typed as "[[" or chosen as a block. */

import { Extension, type Editor } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type { TargetHit } from "@/lib/links/targets";
import { applyChange, type Change } from "./change";

/** What can be named from the source of the editor. Null when the source is not seen any more. */
export type FindTargets = (text: string) => Promise<TargetHit[] | null>;

/** Those of editors that can search. The others do not offer a reference. */
const searching = new WeakSet<Schema>();

export const references = Extension.create({
  name: "references",
  addProseMirrorPlugins() {
    searching.add(this.editor.schema);
    return [];
  },
});

/** Whether a reference can stand at the cursor, which is not in code. */
function fits({ selection: { $from, empty }, schema }: EditorState) {
  const { parent } = $from;
  const type = schema.nodes.reference;
  return (
    empty &&
    type !== undefined &&
    !parent.type.spec.code &&
    !$from.marks().some((it) => it.type.name === "code") &&
    parent.canReplaceWith($from.index(), $from.index(), type)
  );
}

/** The same as typing "[[", which opens the search. */
export const startReference: Change = (tr) => {
  const { schema } = tr.doc.type;
  const { $from, empty } = tr.selection;
  const type = schema.nodes.reference;
  if (!searching.has(schema) || !type || !empty) return false;
  if ($from.parent.type.spec.code) return false;
  if (!$from.parent.canReplaceWith($from.index(), $from.index(), type)) {
    return false;
  }
  tr.insertText("[[");
  return true;
};

export type ReferenceQuery = { start: number; text: string };

export function referenceQuery(editor: Editor): ReferenceQuery | null {
  const { state } = editor;
  if (!editor.isEditable || !editor.isFocused || !fits(state)) return null;
  const { $from, from } = state.selection;
  const { parent, parentOffset } = $from;
  const before = parent.textBetween(
    Math.max(0, parentOffset - 102),
    parentOffset,
    null,
    "\ufffc",
  );
  const text = /\[\[([^[\]\ufffc]{0,100})$/.exec(before)?.[1];
  return text === undefined ? null : { start: from - text.length - 2, text };
}

/** Puts the chosen object in the place of what was typed. */
export function insertReference(
  { view }: Editor,
  start: number,
  { kind, id }: Pick<TargetHit, "kind" | "id">,
) {
  applyChange(view, (tr) => {
    const node = tr.doc.type.schema.nodes.reference!.create({
      kind,
      target: id,
    });
    tr.replaceWith(start, tr.selection.from, node);
    return true;
  });
  view.focus();
}
