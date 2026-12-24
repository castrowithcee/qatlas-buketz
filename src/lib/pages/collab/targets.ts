/** The objects a page points to. */

import { isObject, NODES } from "../format/schema";
import type { TitleKind } from "../format/write-inline";

export interface Target {
  kind: TitleKind;
  id: string;
}

/** The attribute with which a node shows a file, null for every other node. */
export function fileAttribute({
  type,
  attrs,
}: {
  type?: unknown;
  attrs?: unknown;
}): "file" | "target" | null {
  if (type === "image" || type === "file") return "file";
  const isReference = type === "reference" || type === "bookmark";
  return isReference && isObject(attrs) && attrs.kind === "file"
    ? "target"
    : null;
}

/** Each object once, in document order. Unknown blocks are left out, no output shows what they point to. */
export function listTargets(content: unknown[]): Target[] {
  const result = new Map<string, Target>();
  const isId = NODES.get("reference")!.attrs!.target!;
  const isKind = NODES.get("reference")!.attrs!.kind!;
  const stack = content.toReversed();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    const attrs = isObject(node.attrs) ? node.attrs : {};
    const [kind, id] =
      node.type === "mention"
        ? ["account", attrs.account]
        : node.type === "base" || node.type === "board"
          ? [node.type, attrs[node.type]]
          : node.type === "file" || node.type === "image"
            ? ["file", attrs.file]
            : isKind(attrs.kind)
              ? [attrs.kind, attrs.target]
              : [];
    if (isId(id)) {
      const target = { kind, id } as Target;
      result.set(keyOf(target), target);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content.toReversed()) stack.push(child);
    }
  }
  return [...result.values()];
}

/** The foreign addresses that weblinks and bookmarks show, each once, as they are stored. */
export function listLinkAddresses(content: unknown[]): string[] {
  const result = new Set<string>();
  const stack = content.toReversed();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    const href = isObject(node.attrs) ? node.attrs.href : undefined;
    if (
      (node.type === "weblink" || node.type === "bookmark") &&
      typeof href === "string" &&
      /^https?:/i.test(href)
    ) {
      result.add(href);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content.toReversed()) stack.push(child);
    }
  }
  return [...result];
}

export const keyOf = ({ kind, id }: Target) => `${kind} ${id}`;
