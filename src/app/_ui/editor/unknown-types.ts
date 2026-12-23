import * as Y from "yjs";
import { MARKS, NODES } from "@/lib/pages/format/schema";

/** What the schema of an editor has to know about a type that this version does not. */
export type UnknownNodeType = {
  isInline: boolean;
  /** Attributes, in no order. */
  attrs: Set<string>;
  holds: Set<"text" | "blocks">;
};
export type UnknownTypes = {
  nodes: Map<string, UnknownNodeType>;
  marks: Map<string, Set<string>>;
};

const TEXTUAL = ["inline", "text", "code"];
/** Names that mean something else in every editor. A page with such a block cannot be edited. */
const RESERVED = ["doc", "text"];

/** Every type in a page that is not part of the format. An editor without them could not show the page. */
export function findUnknownTypes(root: Y.XmlFragment): UnknownTypes {
  const found: UnknownTypes = { nodes: new Map(), marks: new Map() };

  function visitText(text: Y.XmlText) {
    for (const { attributes = {} } of text.toDelta() as {
      attributes?: Record<string, object>;
    }[]) {
      for (const [key, attrs] of Object.entries(attributes)) {
        // Marks that may stand on the same text more than once have a hash in their key.
        const name = key.replace(/--[a-zA-Z0-9+/=]{8}$/, "");
        if (MARKS.has(name)) continue;
        const known = found.marks.get(name) ?? new Set();
        Object.keys(attrs ?? {}).forEach((attr) => known.add(attr));
        found.marks.set(name, known);
      }
    }
  }

  function visit(parent: Y.XmlFragment) {
    const children = parent.toArray() as unknown[];
    const name = parent instanceof Y.XmlElement ? parent.nodeName : null;
    const spec = name === null ? undefined : NODES.get(name);
    const own = name === null ? undefined : found.nodes.get(name);
    const isTextual = spec
      ? TEXTUAL.includes(spec.content as string)
      : children.some(
          (child) =>
            child instanceof Y.XmlText ||
            (child instanceof Y.XmlElement &&
              NODES.get(child.nodeName)?.group === "inline"),
        );
    if (children.length > 0) own?.holds.add(isTextual ? "text" : "blocks");
    for (const child of children) {
      if (child instanceof Y.XmlText) visitText(child);
      if (!(child instanceof Y.XmlElement)) continue;
      if (!NODES.has(child.nodeName) && !RESERVED.includes(child.nodeName)) {
        const type = found.nodes.get(child.nodeName) ?? {
          isInline: isTextual,
          attrs: new Set(),
          holds: new Set(),
        };
        Object.keys(child.getAttributes()).forEach((it) => type.attrs.add(it));
        found.nodes.set(child.nodeName, type);
      }
      visit(child);
    }
  }
  visit(root);
  return found;
}

/** Equal for types that make the same schema. */
export function keyOfTypes({ nodes, marks }: UnknownTypes): string {
  return JSON.stringify([
    [...nodes].map(([name, { isInline, attrs, holds }]) => [
      name,
      isInline,
      [...attrs].sort(),
      [...holds].sort(),
    ]),
    [...marks].map(([name, attrs]) => [name, [...attrs].sort()]),
  ]);
}
