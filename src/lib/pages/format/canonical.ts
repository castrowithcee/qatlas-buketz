/**
 * One spelling for content that means the same: marks in a fixed order, neighbouring texts with equal marks as one,
 * no empty lists. Markdown shows no difference between these spellings, so reading it always gives this one.
 */

import { childPlace, isObject, type Place } from "./schema";
import type { Inline, Mark, UnknownNode } from "./types";

/** From the outside to the inside. */
export const MARK_ORDER = [
  "link",
  "color",
  "underline",
  "bold",
  "italic",
  "strike",
  "code",
];

export function sortMarks(marks: Mark[]): Mark[] {
  return marks.toSorted(
    (a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type),
  );
}

/** Equal for equal marks, whatever the order of their attributes. */
export function markKey(mark: Mark): string {
  const attrs = "attrs" in mark ? Object.entries(mark.attrs) : [];
  return JSON.stringify([mark.type, ...attrs.toSorted()]);
}

/** Equal for equal values, whatever the order of their keys. */
export const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_, it: unknown) =>
    isObject(it)
      ? Object.fromEntries(
          Object.entries(it).toSorted(([a], [b]) => (a < b ? -1 : 1)),
        )
      : it,
  );

/** Takes known inline objects only. */
export function canonicalInline(nodes: Inline[]): Inline[] {
  const result: Inline[] = [];
  let lastKey = "";
  for (const { marks = [], ...node } of nodes) {
    const sorted = sortMarks(marks as Mark[]);
    const key = sorted.map(markKey).join();
    const last = result.at(-1);
    if (node.type === "text" && last?.type === "text" && key === lastKey) {
      last.text += node.text;
    } else {
      result.push({ ...node, ...(sorted.length > 0 && { marks: sorted }) });
    }
    lastKey = key;
  }
  return result;
}

export function hasUnknownInline(nodes: unknown[]): boolean {
  return nodes.some(
    (node) =>
      !isObject(node) ||
      !INLINE.has(node.type as string) ||
      (Array.isArray(node.marks) &&
        node.marks.some((mark) => !MARK_ORDER.includes(mark.type))),
  );
}
const INLINE = new Set([
  "text",
  "hardBreak",
  "reference",
  "weblink",
  "mention",
]);

/** The canonical spelling of a valid page or block. Unknown blocks and what stands in them stay as they are. */
export function canonical<T>(node: T): T {
  return convert(node as UnknownNode, "block") as T;
}

function convert(node: UnknownNode, place: Place): UnknownNode {
  const below = node.type === "doc" ? "block" : childPlace({ ...node }, place);
  if (below === "opaque") return node;
  const { content = [], ...rest } = node;
  if (content.length === 0) return rest;
  if (below === "inline") {
    return hasUnknownInline(content)
      ? node
      : { ...rest, content: canonicalInline(content as Inline[]) };
  }
  return {
    ...rest,
    content: content.map((child) => convert(child as UnknownNode, below)),
  };
}
