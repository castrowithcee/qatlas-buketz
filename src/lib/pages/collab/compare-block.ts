/** What differs between two states of one block, down to the words. */

import { isDeepStrictEqual } from "node:util";
import type { Item } from "../format/match-tree";
import { NODES } from "../format/schema";
import { PLACEHOLDER, type UnknownNode } from "../format/types";
import type { BLOCK_DIFFERENCES } from "../rules";
import { pairChildren } from "./update";
import {
  compareWords,
  cut,
  MAX_DIFFERENCES,
  toRuns,
  type Part,
  type Run,
} from "./update-text";

type Difference = (typeof BLOCK_DIFFERENCES)[number];

export interface BlockChange {
  /** Null for a block of an unknown type without one. */
  id: string | null;
  type: string;
  /** `changed` only concerns the block itself, not the blocks inside. */
  change: ("added" | "removed" | "moved" | "changed")[];
  differs: Difference[];
  /** Names of the attributes that differ. */
  attributes: string[];
}

/**
 * To find the words of one text costs about the square of the differences. This is for all texts together, some
 * seconds. After that a changed text is shown as replaced.
 */
const MAX_COST = 20 * MAX_DIFFERENCES ** 2;

export type WordFinder = (before: Run[], after: Run[]) => Part[];

/** Finds the words of all texts of one comparison. */
export function createWordFinder(): WordFinder {
  let left = MAX_COST;
  return (before, after) => {
    const limit = Math.min(MAX_DIFFERENCES, Math.floor(Math.sqrt(left)));
    const { parts, differences } = compareWords(before, after, limit);
    left -= Math.min(limit, differences) ** 2;
    return parts;
  };
}

const contentOf = (node: UnknownNode) => (node.content ?? []) as UnknownNode[];

/** Two states of one block. Its texts are cut where they differ, and `labels` gets what happened to the pieces. */
export function compareItem(
  was: Item,
  is: Item,
  words: WordFinder,
  labels: Map<unknown, string>,
): Pick<BlockChange, "differs" | "attributes"> {
  const differs = new Set<Difference>();
  const attributes = new Set<string>();
  const compareAttributes = (a: UnknownNode, b: UnknownNode) => {
    const [old, now] = [a.attrs ?? {}, b.attrs ?? {}];
    const names = new Set([...Object.keys(old), ...Object.keys(now)]);
    const different = [...names].filter(
      (name) => name !== "id" && !isDeepStrictEqual(old[name], now[name]),
    );
    for (const name of different) attributes.add(name);
    return different.length > 0;
  };
  const compareTexts = (a: UnknownNode, b: UnknownNode) => {
    for (const it of compareText(a, b, words, labels)) differs.add(it);
  };

  compareAttributes(was.node, is.node);
  if (was.node.type !== is.node.type) differs.add("type");
  if (was.type === PLACEHOLDER || is.type === PLACEHOLDER) {
    if (!isDeepStrictEqual(was.node.content, is.node.content)) {
      differs.add("content");
    }
  } else if (was.type === "tableRow" && is.type === "tableRow") {
    const [old, now] = [contentOf(was.node), contentOf(is.node)];
    const pairs = pairChildren(old, now);
    const [kept, keptNow] = [0, 1].map(
      (side) => new Set(pairs.map((it) => it[side])),
    );
    for (const [a, b] of pairs) {
      if (compareAttributes(old[a]!, now[b]!)) {
        labels.set(old[a], "changed").set(now[b], "changed");
      }
      compareTexts(old[a]!, now[b]!);
    }
    for (const [cells, stayed, change] of [
      [old, kept, "removed"],
      [now, keptNow, "added"],
    ] as const) {
      cells.forEach((cell, index) => {
        if (stayed!.has(index)) return;
        labels.set(cell, change);
        differs.add("content");
      });
    }
  } else {
    const [a, b] = [textHolder(was.node), textHolder(is.node)];
    if (a && b) compareTexts(a, b);
  }
  if (attributes.size > 0) differs.add("attributes");
  return {
    differs: [...differs],
    attributes: [...attributes],
  };
}

/** The node whose content is the text of the block itself. */
function textHolder(node: UnknownNode): UnknownNode | undefined {
  if (node.type === "details") return contentOf(node)[0];
  const content = NODES.get(node.type)?.content;
  return content === "inline" || content === "code" ? node : undefined;
}

function compareText(
  was: UnknownNode,
  is: UnknownNode,
  words: WordFinder,
  labels: Map<unknown, string>,
): Set<Difference> {
  const found = new Set<Difference>();
  if (isDeepStrictEqual(was.content, is.content)) return found;
  const [before, after] = [toRuns(contentOf(was)), toRuns(contentOf(is))];
  const [old, now]: [UnknownNode[], UnknownNode[]] = [[], []];
  const add = (nodes: UnknownNode[], run: Run, change?: string) => {
    const { node, text, marks } = run;
    const copy = node
      ? { ...node }
      : { type: "text", text, ...(marks && { marks }) };
    nodes.push(copy);
    if (change) labels.set(copy, change);
  };
  for (const { was: range, is: replaced, at } of words(before, after)) {
    if (replaced) {
      found.add("text");
      for (const run of cut(before, range)) add(old, run, "removed");
      for (const run of cut(after, replaced)) add(now, run, "added");
      continue;
    }
    const shift = at - range[0];
    for (const run of cut(before, range)) {
      for (const other of cut(after, [run.from + shift, run.to + shift])) {
        const isSame = isDeepStrictEqual(run.formats, other.formats);
        if (!isSame) found.add("format");
        const change = isSame ? undefined : "formatted";
        // The same words on both sides, each with its own marks.
        add(old, { ...other, marks: run.marks }, change);
        add(now, other, change);
      }
    }
  }
  if (old.length > 0) was.content = old;
  if (now.length > 0) is.content = now;
  return found;
}
