import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  FORMAT_VERSION,
  type Page,
  type UnknownNode,
} from "@/lib/pages/format/types";
import { pageToMarkdown } from "@/lib/pages/format/write";
import type { Refusal } from "./limits";
import { nodeJson } from "./node-json";

/** A new block has no ID yet, and without that no attributes at all. */
export const withAttrs = (node: UnknownNode): UnknownNode => ({
  ...node,
  attrs: node.attrs ?? {},
  ...(node.content && {
    content: node.content.map((it) => withAttrs(it as UnknownNode)),
  }),
});

const lengths = new WeakMap<Node, number>();
/** Nodes never change, so each is written out once. */
function lengthIn(block: Node): number {
  let length = lengths.get(block);
  if (length === undefined) {
    const page = {
      formatVersion: FORMAT_VERSION,
      type: "doc",
      content: [withAttrs(nodeJson(block))],
    } as Page;
    length = pageToMarkdown(page).length;
    lengths.set(block, length);
  }
  return length;
}

/** As Markdown, with an empty line between two blocks. */
export const textLength = (doc: Node): number =>
  doc.children.reduce((sum, block) => sum + lengthIn(block) + 1, -1);

/** Refuses a text that would be longer as Markdown. One that is too long already may still become shorter. */
export const textLimit =
  (maxLength: number) => (onRefused: (code: Refusal) => void) =>
    Extension.create({
      name: "textLimit",
      addProseMirrorPlugins: () => [
        new Plugin({
          filterTransaction(tr) {
            if (!tr.docChanged || tr.getMeta(ySyncPluginKey)) return true;
            const length = textLength(tr.doc);
            const isAllowed =
              length <= maxLength || length <= textLength(tr.before);
            if (!isAllowed) onRefused("text_too_long");
            return isAllowed;
          },
        }),
      ],
    });
