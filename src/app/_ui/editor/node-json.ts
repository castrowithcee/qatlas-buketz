import { Mark, type Node, type Schema } from "@tiptap/pm/model";
import { MARKS_ATTRIBUTE } from "@/lib/pages/collab/shape";
import type { UnknownMark, UnknownNode } from "@/lib/pages/format/types";

/** In an editor every attribute has a value, and `null` says that it is missing. */
const present = (attrs: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(attrs).filter(([, value]) => value !== null),
  );

const withAttrs = (attrs: Record<string, unknown>) =>
  Object.keys(attrs).length > 0 && { attrs };

const markJson = ({ type, attrs }: Mark): UnknownMark => ({
  type: type.name,
  ...withAttrs(present(attrs)),
});

/** A node of the editor in the block format. */
export function nodeJson(node: Node): UnknownNode {
  if (node.isText) {
    return {
      type: "text",
      text: node.text!,
      ...(node.marks.length > 0 && { marks: node.marks.map(markJson) }),
    };
  }
  const { [MARKS_ATTRIBUTE]: marks, ...attrs } = present(node.attrs);
  return {
    type: node.type.name,
    ...withAttrs(attrs),
    ...(node.childCount > 0 && { content: node.children.map(nodeJson) }),
    ...(Array.isArray(marks) && { marks: marks as UnknownMark[] }),
  };
}

/** A node of the block format for the editor. */
export function jsonNode(schema: Schema, json: UnknownNode): Node {
  const { type, attrs, text, marks = [], content = [] } = json;
  if (type === "text") {
    const own = marks.map((it) => schema.markFromJSON(it));
    return schema.text(text!, Mark.setFrom(own));
  }
  return schema.node(
    type,
    { ...attrs, ...(marks.length > 0 && { [MARKS_ATTRIBUTE]: marks }) },
    content.map((it) => jsonNode(schema, it as UnknownNode)),
  );
}
