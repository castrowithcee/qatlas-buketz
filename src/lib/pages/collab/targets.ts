/** The objects a page points to. */

import { isObject, NODES, showsBase } from "../format/schema";
import { findShortIds, MAX_SHORT_IDS, runsOf } from "../format/short-ids";
import type { TitleKind } from "../format/write-inline";

export interface Target {
  kind: TitleKind;
  id: string;
}
/** One that a reader sees. `pages`: of an app the ids of its pages that the reader gets. */
export type VisibleTarget = Target & { pages?: readonly string[] };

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
        : showsBase(node.type)
          ? ["base", attrs.base]
          : node.type === "app" || node.type === "board"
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

/**
 * The short ids that are written in the text, each once. They are no targets of the page, which only has their text:
 * only what is shown to a reader asks for them.
 */
export function listShortIds(content: unknown[]): Target[] {
  const result = new Set<string>();
  const stack = content.toReversed();
  while (stack.length > 0 && result.size < MAX_SHORT_IDS) {
    const node = stack.pop();
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    if (node.type === "codeBlock" || !Array.isArray(node.content)) continue;
    for (const { id } of findShortIds(runsOf(node.content))) result.add(id);
    for (const child of node.content.toReversed()) stack.push(child);
  }
  return [...result]
    .slice(0, MAX_SHORT_IDS)
    .map((id) => ({ kind: "short_id", id }));
}

export type BaseBlock = { baseId: string; viewId: string | null };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The base and view that a node shows, in lower case. Null for every other node and for ids that no base has. */
export function baseBlockOf({
  type,
  attrs,
}: Record<string, unknown>): BaseBlock | null {
  if (type !== "base" || !isObject(attrs)) return null;
  const { base, view } = attrs;
  const isId = (id: unknown): id is string =>
    typeof id === "string" && UUID.test(id);
  if (!isId(base) || (view !== undefined && !isId(view))) return null;
  return {
    baseId: base.toLowerCase(),
    viewId: view?.toLowerCase() ?? null,
  };
}

/** Of all blocks of a page, each once. Unknown blocks are left out, like in listTargets. */
export function listBaseBlocks(content: unknown[]): BaseBlock[] {
  const result = new Map<string, BaseBlock>();
  const stack = content.toReversed();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    const block = baseBlockOf(node);
    if (block) result.set(baseBlockKey(block), block);
    if (Array.isArray(node.content)) {
      for (const child of node.content.toReversed()) stack.push(child);
    }
  }
  return [...result.values()];
}

export const baseBlockKey = ({ baseId, viewId }: BaseBlock) =>
  `${baseId} ${viewId}`;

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
