import { Extension, isMacOS } from "@tiptap/core";
import { Fragment, Slice, type Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { createBlockId, isBlockId } from "@/lib/pages/format/ids";
import { NODES } from "@/lib/pages/format/schema";

/** Whether a node has an ID that has to be the only one in the page. */
const hasOwnId = ({ type, attrs }: Node) =>
  NODES.get(type.name)?.id ?? isBlockId(attrs.id);

/** The same content as a copy: every block gets another ID, also those inside of unknown ones. */
export function withNewIds(content: Fragment): Fragment {
  return Fragment.from(
    content.content.map((node) =>
      node.isText
        ? node
        : node.type.create(
            hasOwnId(node)
              ? { ...node.attrs, id: createBlockId() }
              : node.attrs,
            withNewIds(node.content),
            node.marks,
          ),
    ),
  );
}

/** Line breaks and tabs are characters in code only, any other control character nowhere. */
function withoutControls(content: Fragment, isCode = false): Fragment {
  return Fragment.from(
    content.content.map((node) => {
      if (!node.isText) {
        return node.copy(withoutControls(node.content, node.type.spec.code));
      }
      const pattern = isCode ? /(?![\n\t])\p{Cc}/gu : /\p{Cc}/gu;
      const text = node.text!.toWellFormed().replace(pattern, " ");
      return text === node.text
        ? node
        : node.type.schema.text(text, node.marks);
    }),
  );
}

/** Where which ID has to be set: a block without one, or one that stands in the page twice. */
function findIdsToSet(doc: Node): [pos: number, id: string][] {
  const seen = new Map<string, { pos: number; node: Node }>();
  const result: [number, string][] = [];
  doc.descendants((node, pos) => {
    if (hasOwnId(node)) {
      const { id } = node.attrs;
      const first = isBlockId(id) ? seen.get(id) : undefined;
      if (!isBlockId(id)) result.push([pos, createBlockId()]);
      else if (!first) seen.set(id, { pos, node });
      else if (first.node.textContent || !node.textContent) {
        result.push([pos, createBlockId()]);
      } else {
        // Of a block that was split, the first part with text stays what it was.
        result.push([first.pos, createBlockId()]);
        seen.set(id, { pos, node });
      }
    }
    // Nothing below an unknown block is changed, and text has no blocks.
    return !node.isTextblock && NODES.has(node.type.name);
  });
  return result;
}

export const BlockIds = Extension.create({
  name: "blockIds",
  addProseMirrorPlugins() {
    let isCopying = false;
    return [
      new Plugin({
        appendTransaction(transactions, _, { doc, tr }) {
          // What others changed is mended by the service, once for all.
          const isOwn = transactions.some(
            (it) =>
              it.docChanged && !it.getMeta(ySyncPluginKey)?.isChangeOrigin,
          );
          if (!isOwn) return null;
          for (const [pos, id] of findIdsToSet(doc)) {
            tr.setNodeAttribute(pos, "id", id);
          }
          return tr.docChanged ? tr : null;
        },
        props: {
          handleDOMEvents: {
            drop(_, event) {
              isCopying = isMacOS() ? event.altKey : event.ctrlKey;
              return false;
            },
          },
          transformPasted(slice, view) {
            // Moved inside of the page.
            if (view.dragging && !isCopying) return slice;
            const { spec } = view.state.selection.$from.parent.type;
            const clean = withoutControls(slice.content, spec.code);
            const content = withNewIds(clean);
            return new Slice(content, slice.openStart, slice.openEnd);
          },
        },
      }),
    ];
  },
});
