/** Which changed blocks belong together, by their text. */

import { describeCell, plainTextOf, type Item } from "./match-tree";
import type { UnknownNode } from "./types";

/** From 0 for nothing in common to 1 for equal text. */
const SIMILAR = 0.55;
/** A block that stands alone between the same neighbours needs less, one of another type more. */
const SIMILAR_ALONE = 0.35;
const SIMILAR_OTHER_TYPE = 0.8;

/** Only so many blocks are compared each with each. */
const MAX_PAIRS = 400;
/** In larger groups a block is compared with those at the same place and those that share its rarest letters. */
const MAX_CANDIDATES = 4;
const MAX_OCCURRENCES = 8;
const MAX_TEXT = 5_000;

/** Types that can turn into each other. All others only match their own type. */
const FAMILIES: Record<string, string> = {
  paragraph: "text",
  heading: "text",
  codeBlock: "text",
  bulletList: "list",
  orderedList: "list",
  taskList: "list",
  listItem: "item",
  taskItem: "item",
  blockquote: "box",
  callout: "box",
};
export const familyOf = ({ type }: Item) => FAMILIES[type] ?? type;

/**
 * These keep their ID when they are alone at their place, whatever their text says: a heading is an address, a row has
 * a position, a container is not what stands in it, and an empty block is there to be filled.
 */
const isByPlace = (from: Item, to: Item, isEmpty: (item: Item) => boolean) =>
  !["paragraph", "codeBlock"].includes(from.type) ||
  isEmpty(from) ||
  isEmpty(to);

/** `base` and `draft` are what is left between the same two neighbours. */
export function pairSimilar(base: Item[], draft: Item[]): [Item, Item][] {
  const letters = new Map<Item, Uint32Array>();
  const lettersOf = (item: Item) => {
    const known = letters.get(item) ?? trigrams(plainTextOf(item));
    letters.set(item, known);
    return known;
  };
  const isAlone = (type: string) =>
    [base, draft].every(
      (group) => group.filter((item) => item.type === type).length === 1,
    );
  const aloneTypes = new Set(
    [...new Set(base.map(({ type }) => type))].filter(isAlone),
  );

  const candidates: [b: number, d: number][] =
    base.length * draft.length <= MAX_PAIRS
      ? base.flatMap((_, b) => draft.map((_, d): [number, number] => [b, d]))
      : findCandidates(base, draft, lettersOf);
  const scored = candidates.flatMap(([b, d]) => {
    const [from, to] = [base[b]!, draft[d]!];
    if (familyOf(from) !== familyOf(to)) return [];
    const isSame = from.type === to.type;
    const least = !isSame
      ? SIMILAR_OTHER_TYPE
      : aloneTypes.has(from.type)
        ? SIMILAR_ALONE
        : SIMILAR;
    const score = Math.max(
      similarity(lettersOf(from), lettersOf(to)),
      from.type === "tableRow" ? equalCells(from.node, to.node) : 0,
    );
    if (score < least) return [];
    return [{ from, to, isSame, score, distance: Math.abs(b - d) }];
  });
  scored.sort(
    (x, y) =>
      Number(y.isSame) - Number(x.isSame) ||
      y.score - x.score ||
      x.distance - y.distance,
  );

  const pairs: [Item, Item][] = [];
  const taken = new Set<Item>();
  const take = (from: Item, to: Item) => {
    if (taken.has(from) || taken.has(to)) return;
    taken.add(from).add(to);
    pairs.push([from, to]);
  };
  for (const { from, to } of scored) take(from, to);
  for (const type of aloneTypes) {
    const isType = (item: Item) => item.type === type;
    const [from, to] = [base.find(isType)!, draft.find(isType)!];
    const isEmpty = (item: Item) => lettersOf(item).length === 0;
    if (isByPlace(from, to, isEmpty)) take(from, to);
  }
  return pairs;
}

function findCandidates(
  base: Item[],
  draft: Item[],
  lettersOf: (item: Item) => Uint32Array,
): [number, number][] {
  const places = new Map<number, number[]>();
  base.forEach((item, index) => {
    for (const code of new Set(lettersOf(item))) {
      const list = places.get(code);
      if (!list) places.set(code, [index]);
      // One more than allowed marks it as frequent.
      else if (list.length <= MAX_OCCURRENCES) list.push(index);
    }
  });
  const shift = base.length - draft.length;
  return draft.flatMap((item, d) => {
    const votes = new Map<number, number>();
    for (const code of new Set(lettersOf(item))) {
      const list = places.get(code) ?? [];
      if (list.length > MAX_OCCURRENCES) continue;
      for (const b of list) votes.set(b, (votes.get(b) ?? 0) + 1);
    }
    const best = [...votes]
      .toSorted(([, a], [, b]) => b - a)
      .slice(0, MAX_CANDIDATES)
      .map(([b]) => b);
    return [...new Set([...best, d, d + shift])]
      .filter((b) => b >= 0 && b < base.length)
      .map((b): [number, number] => [b, d]);
  });
}

/** Every three neighbouring characters as a number, sorted. */
function trigrams(text: string): Uint32Array {
  const plain = text.slice(0, MAX_TEXT).toLowerCase().replace(/\s+/g, " ");
  const line = plain.trim() === "" ? "" : ` ${plain.trim()} `;
  const codes = new Uint32Array(Math.max(0, line.length - 2));
  for (let index = 0; index < codes.length; index++) {
    codes[index] =
      (line.charCodeAt(index) * 961 + line.charCodeAt(index + 1)) * 961 +
      line.charCodeAt(index + 2);
  }
  return codes.sort();
}

/** Halfway between the share of both texts and that of the shorter one, so a text that only grew is similar. */
function similarity(a: Uint32Array, b: Uint32Array): number {
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 1 : 0;
  let shared = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      shared++;
      i++;
      j++;
    } else if (a[i]! < b[j]!) i++;
    else j++;
  }
  return (
    shared / (a.length + b.length) + shared / Math.min(a.length, b.length) / 2
  );
}

/** The share of cells that stayed as they are at their place. Empty ones say nothing. */
function equalCells(a: UnknownNode, b: UnknownNode): number {
  const cells = (row: UnknownNode) =>
    ((row.content ?? []) as UnknownNode[]).map((cell) =>
      cell.content?.length ? describeCell(cell) : "",
    );
  const [left, right] = [cells(a), cells(b)];
  const filled = [left, right].map((row) => row.filter(Boolean).length);
  const equal = left.filter((cell, index) => cell && cell === right[index]);
  return equal.length / Math.max(...filled, 1);
}
