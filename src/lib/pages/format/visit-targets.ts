import { isObject, NODES, showsBase } from "./schema";
import type { ObjectKind } from "./write-inline";

/** A place where a page points to an object. */
export interface TargetPlace {
  node: Record<string, unknown> & { attrs: Record<string, unknown> };
  /** Of the node, holds the id. */
  attribute: "account" | "file" | "base" | "app" | "board" | "target";
  kind: ObjectKind;
  /** Also of an object that is hidden (`HIDDEN_TARGET`). */
  id: string;
  /** Number of the block at the top level, from 1. */
  block: number;
}

/**
 * Every such place of a valid page in the order of the document. visit may change the node, also into another one.
 * The inside of unknown blocks is left out.
 */
export function visitTargets(
  content: readonly unknown[],
  visit: (place: TargetPlace) => void,
): void {
  // Reversed, so that the calls come in document order.
  const stack = content
    .map((node, index) => [node, index + 1] as const)
    .reverse();
  while (stack.length > 0) {
    const [node, block] = stack.pop()!;
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    if (isObject(node.attrs)) {
      const { attrs } = node;
      const found =
        node.type === "mention"
          ? (["account", "account"] as const)
          : node.type === "image" || node.type === "file"
            ? (["file", "file"] as const)
            : showsBase(node.type)
              ? (["base", "base"] as const)
              : node.type === "app" || node.type === "board"
                ? ([node.type, node.type] as const)
                : (node.type === "reference" || node.type === "bookmark") &&
                    attrs.target !== undefined
                  ? (["target", attrs.kind as ObjectKind] as const)
                  : null;
      if (found) {
        const [attribute, kind] = found;
        const id = attrs[attribute] as string;
        visit({
          node: node as TargetPlace["node"],
          attribute,
          kind,
          id,
          block,
        });
        continue;
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content.toReversed()) stack.push([child, block]);
    }
  }
}
