/**
 * Brings a document from one state of its page to another by changing as little as possible: a block that is equal is
 * not touched at all, a changed one keeps its shared type.
 */

import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { commonSequence, longestIncreasing } from "../format/match-sequence";
import { NODES } from "../format/schema";
import type { Page, UnknownNode } from "../format/types";
import {
  createTypes,
  digestOf,
  itemKey,
  type ReadState,
  type YNode,
} from "./state";
import { MAX_DIFFERENCES, updateText } from "./update-text";

/**
 * Words that a change inserts or deletes one by one. Yjs needs longer for each the larger the page is. All texts after
 * that are replaced from their first to their last difference.
 */
const MAX_WORDS = 20_000;

/** What a change relies on, so that it can be told later whether it still fits. Blocks are named by `itemKey`. */
export interface Footprint {
  /** Got something new. If one is gone, that would be lost. */
  touched: { item: string; block: string | null }[];
  /** Taken away for good, or because the block moved or changed its type, which Yjs has no operation for. */
  removed: {
    item: string;
    block: string | null;
    /** IDs in it. */
    ids: string[];
    digest: string;
    /** An object in a text goes with the text around it: two may remove it. */
    isInline: boolean;
  }[];
  attributes: { item: string; name: string; value?: unknown }[];
}

const contentOf = (node: UnknownNode) => (node.content ?? []) as UnknownNode[];
const idOf = (node: UnknownNode) => node.attrs?.id as string | undefined;

export function updatePage(
  doc: Y.XmlFragment,
  { page, types }: ReadState,
  next: Page,
): Footprint {
  const footprint: Footprint = { touched: [], removed: [], attributes: [] };
  const nodes = new Map([...types].map(([node, type]) => [type, node]));
  let words = MAX_WORDS;

  const noteRemoved = (
    node: UnknownNode,
    item: string,
    around: string | null,
    isInline: boolean,
  ) => {
    const [block, digest] = [idOf(node) ?? around, digestOf(node)];
    const ids = isInline ? [] : idsIn(node);
    footprint.removed.push({ item, block, ids, digest, isInline });
  };

  const update = (
    element: Y.XmlElement,
    old: UnknownNode,
    node: UnknownNode,
    around: string | null,
  ) => {
    if (old === node || isDeepStrictEqual(old, node)) return;
    const block = idOf(old) ?? around;
    const item = itemKey(element);
    footprint.touched.push({ item, block });

    const [was, is] = [old.attrs ?? {}, node.attrs ?? {}];
    for (const name of new Set([...Object.keys(was), ...Object.keys(is)])) {
      if (isDeepStrictEqual(was[name], is[name])) continue;
      setAttribute(element, name, is[name]);
      footprint.attributes.push({ item, name, value: is[name] });
    }
    if (holdsText(node)) {
      const watcher = {
        written: (type: YNode) =>
          footprint.touched.push({ item: itemKey(type), block }),
        removed: (gone: UnknownNode, type: Y.XmlElement) =>
          noteRemoved(gone, itemKey(type), block, true),
      };
      const nodeOf = (it: Y.XmlElement) => nodes.get(it)!;
      const limit = Math.min(MAX_DIFFERENCES, words);
      const content = contentOf(node);
      words -= Math.min(
        words,
        updateText(element, nodeOf, content, watcher, limit),
      );
    } else updateChildren(element, contentOf(old), contentOf(node), block);
  };

  const updateChildren = (
    parent: Y.XmlFragment | Y.XmlElement,
    before: UnknownNode[],
    after: UnknownNode[],
    around: string | null,
  ) => {
    const pairs = pairChildren(before, after);
    const stays = longestIncreasing(pairs.map(([from]) => from));
    const kept = new Map(stays.map((at) => [pairs[at]![1], pairs[at]![0]]));
    const keptBefore = new Set(kept.values());

    const places = new Map(
      parent.toArray().map((type, index) => [type as unknown, index]),
    );
    for (const [index, node] of [...before.entries()].reverse()) {
      if (keptBefore.has(index)) continue;
      const element = types.get(node)!;
      noteRemoved(node, itemKey(element), around, false);
      parent.delete(places.get(element)!, 1);
    }
    const live = new Map(
      parent.toArray().map((type, index) => [type as unknown, index]),
    );
    let at = parent.length;
    let added: UnknownNode[] = [];
    const flush = () => {
      if (added.length > 0) parent.insert(at, createTypes(added.reverse()));
      added = [];
    };
    // From the end, so that places before stay as they are.
    for (let index = after.length - 1; index >= 0; index--) {
      const from = kept.get(index);
      if (from === undefined) {
        added.push(after[index]!);
        continue;
      }
      flush();
      const element = types.get(before[from]!)!;
      at = live.get(element)!;
      update(element, before[from]!, after[index]!, around);
    }
    flush();
  };

  updateChildren(doc, contentOf(page as never), contentOf(next as never), null);
  return footprint;
}

export function setAttribute(
  element: Y.XmlElement,
  name: string,
  value: unknown,
) {
  if (value === undefined) element.removeAttribute(name);
  else element.setAttribute(name, value as string);
}

function holdsText({ type }: UnknownNode): boolean {
  const content = NODES.get(type)?.content;
  return content === "inline" || content === "text" || content === "code";
}

function idsIn(node: UnknownNode): string[] {
  const own = idOf(node);
  return [
    ...(typeof own === "string" ? [own] : []),
    ...contentOf(node).flatMap((child) => idsIn(child)),
  ];
}

/**
 * Places before and after of what is the same child: by its ID, and parts without one, such as cells, by their content
 * and then their order. A shared type cannot change its name, so only children of one type are pairs.
 */
export function pairChildren(
  before: UnknownNode[],
  after: UnknownNode[],
): [number, number][] {
  const byId = new Map(before.map((node, index) => [idOf(node), index]));
  const pairs: [number, number][] = [];
  const nameless: number[] = [];
  after.forEach((node, index) => {
    const id = idOf(node);
    if (id === undefined) nameless.push(index);
    const from = id === undefined ? undefined : byId.get(id);
    if (from !== undefined && canUpdate(before[from]!, node)) {
      pairs.push([from, index]);
    }
  });

  const namelessBefore = [...before.keys()].filter(
    (index) => idOf(before[index]!) === undefined,
  );
  const keys = new Map<string, number>();
  const keyOf = (node: UnknownNode) => {
    const digest = digestOf(node);
    const key = keys.get(digest) ?? keys.size;
    keys.set(digest, key);
    return key;
  };
  const same = commonSequence(
    namelessBefore.map((index) => keyOf(before[index]!)),
    nameless.map((index) => keyOf(after[index]!)),
  );
  let [left, right] = [0, 0];
  for (const [a, b] of [...same, [namelessBefore.length, nameless.length]]) {
    for (; left < a! && right < b!; left++, right++) {
      const [from, to] = [namelessBefore[left]!, nameless[right]!];
      if (canUpdate(before[from]!, after[to]!)) pairs.push([from, to]);
    }
    if (a! < namelessBefore.length) {
      pairs.push([namelessBefore[a!]!, nameless[b!]!]);
    }
    [left, right] = [a! + 1, b! + 1];
  }
  return pairs.toSorted((a, b) => a[1] - b[1]);
}

/** The inside of an unknown block is only known as a whole. */
const canUpdate = (old: UnknownNode, node: UnknownNode) =>
  old.type === node.type &&
  (NODES.has(node.type) || isDeepStrictEqual(old, node));
