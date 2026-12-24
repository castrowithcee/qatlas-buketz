import { Node } from "@tiptap/core";
import { chipView } from "./chip";
import { storedPath } from "./document";

const Formula = Node.create({ name: "doc", topNode: true, content: "line+" });

const Line = Node.create({
  name: "line",
  content: "(text | field)*",
  whitespace: "pre",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: () => ["p", 0],
});

const Text = Node.create({ name: "text" });

/** The way to a field, by ids. Its name is only a decoration, because it can change. */
const field = (iconOf: Parameters<typeof chipView>[0]) =>
  Node.create({
    name: "field",
    inline: true,
    atom: true,
    selectable: false,
    draggable: false,
    addAttributes: () => ({ path: { default: [], rendered: false } }),
    renderHTML: ({ node }) => ["span", {}, storedPath(node.attrs.path)],
    addNodeView:
      () =>
      ({ node, view, getPos, decorations, innerDecorations }) =>
        chipView(iconOf)(node, view, getPos, decorations, innerDecorations),
  });

export const formulaNodes = (iconOf: Parameters<typeof chipView>[0]) => [
  Formula,
  Line,
  Text,
  field(iconOf),
];
