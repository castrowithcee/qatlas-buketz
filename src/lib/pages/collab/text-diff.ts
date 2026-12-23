/** Differences between texts, and how those of two authors come together. */

import { diffArrays } from "diff";
import { commonSequence } from "../format/match-sequence";

/** `from` to `to` was replaced by `start` to `end` of the other side. Between two of them both sides are equal. */
export interface Hunk {
  from: number;
  to: number;
  start: number;
  end: number;
}

/** The search costs about the square of it. Beyond, all between the common start and end counts as different. */
const MAX_DIFFERENCES = 500;

export function diffTokens(
  a: string[],
  b: string[],
  maxEditLength = MAX_DIFFERENCES,
): Hunk[] {
  const limit = Math.min(a.length, b.length);
  let start = 0;
  while (start < limit && a[start] === b[start]) start++;
  let rest = 0;
  while (rest < limit - start && a.at(-1 - rest) === b.at(-1 - rest)) rest++;
  const [endA, endB] = [a.length - rest, b.length - rest];
  if (start === endA && start === endB) return [];
  const patch = diffArrays(a.slice(start, endA), b.slice(start, endB), {
    maxEditLength,
  });
  if (!patch) return [{ from: start, to: endA, start, end: endB }];
  const pairs: [number, number][] = [];
  let [left, right] = [start, start];
  for (const { added, removed, count } of patch) {
    if (!added && !removed) {
      for (let n = 0; n < count; n++) pairs.push([left + n, right + n]);
    }
    if (!added) left += count;
    if (!removed) right += count;
  }
  return between(pairs, [start, start], [endA, endB]).map((hunk, index, all) =>
    moveSpace(hunk, a, b, all[index - 1]),
  );
}

/** Of `a b` with a new word, ` new` was added rather than `new `: the space behind may be a line break by hand. */
function moveSpace(
  hunk: Hunk,
  a: string[],
  b: string[],
  last: Hunk | undefined,
): Hunk {
  const { from, to, start, end } = hunk;
  const moved = from === to ? b[end - 1] : start === end ? a[to - 1] : null;
  if (moved !== " " || a[from - 1] !== " ") return hunk;
  if (last && last.to >= from - 1) return hunk;
  return { from: from - 1, to: to - 1, start: start - 1, end: end - 1 };
}

/** What lies between pairs of equal places. */
function between(
  pairs: [number, number][],
  [from, start]: [number, number],
  end: [number, number],
): Hunk[] {
  const hunks: Hunk[] = [];
  for (const [a, b] of [...pairs, end]) {
    if (a > from || b > start) hunks.push({ from, to: a, start, end: b });
    [from, start] = [a + 1, b + 1];
  }
  return hunks;
}

const toLines = (text: string) =>
  text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];
const toWords = (text: string) =>
  text.match(/\r\n|[\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]/gu) ?? [];

/** Numbers that are equal for equal values. */
export function numberAll(...lists: string[][]): number[][] {
  const numbers = new Map<string, number>();
  return lists.map((list) =>
    list.map((value) => {
      const number = numbers.get(value) ?? numbers.size;
      numbers.set(value, number);
      return number;
    }),
  );
}

/** Where each token begins, and the end of the last one. */
export function offsetsOf(tokens: string[]): number[] {
  let at = 0;
  return [0, ...tokens.map((token) => (at += token.length))];
}

/** Characters that differ, found line by line first and then word by word. */
export function diffText(a: string, b: string, maxEditLength?: number): Hunk[] {
  const [linesA, linesB] = [toLines(a), toLines(b)];
  const [keysA, keysB] = numberAll(linesA, linesB);
  const [atA, atB] = [offsetsOf(linesA), offsetsOf(linesB)];
  const pairs = commonSequence(keysA!, keysB!);
  const ends: [number, number] = [linesA.length, linesB.length];
  return between(pairs, [0, 0], ends).flatMap((lines) => {
    const [from, start] = [atA[lines.from]!, atB[lines.start]!];
    const wordsA = toWords(a.slice(from, atA[lines.to]));
    const wordsB = toWords(b.slice(start, atB[lines.end]));
    const [inA, inB] = [offsetsOf(wordsA), offsetsOf(wordsB)];
    return diffTokens(wordsA, wordsB, maxEditLength).map((hunk) => ({
      from: from + inA[hunk.from]!,
      to: from + inA[hunk.to]!,
      start: start + inB[hunk.start]!,
      end: start + inB[hunk.end]!,
    }));
  });
}

/** The hunks as changes of what `ours` made of the same base, `null` if both changed the same place. */
export function rebase(ours: Hunk[], theirs: Hunk[]): Hunk[] | null {
  const result: Hunk[] = [];
  let next = 0;
  let shift = 0;
  for (const { from, to, start, end } of theirs) {
    for (; next < ours.length && ours[next]!.to <= from; next++) {
      const own = ours[next]!;
      // Of two insertions at one place the new one comes first.
      if (own.from === from && from === to) break;
      shift = own.end - own.to;
    }
    const own = ours[next];
    if (own && own.to > from && own.from < to) return null;
    result.push({ from: from + shift, to: to + shift, start, end });
  }
  return result;
}

/** `a` with what the hunks take from `b`. */
export function apply<T extends string | string[]>(
  a: T,
  hunks: Hunk[],
  b: T,
): T {
  let at = 0;
  const parts: T[] = [];
  for (const { from, to, start, end } of hunks) {
    parts.push(a.slice(at, from) as T, b.slice(start, end) as T);
    at = to;
  }
  parts.push(a.slice(at) as T);
  return (typeof a === "string" ? parts.join("") : parts.flat()) as T;
}

/** What only `theirs` changed. Inserted lines also count as shared if `ours` inserted more around them. */
export function withoutShared(
  [ours, ourText]: [Hunk[], string],
  [theirs, theirText]: [Hunk[], string],
): Hunk[] {
  const byPlace = new Map<string, string>();
  for (const { from, to, start, end } of ours) {
    byPlace.set(`${from}:${to}`, ourText.slice(start, end));
  }
  const removed = ours.filter(({ start, end }) => start === end);
  return theirs.flatMap((hunk) => {
    const { from, to, start, end } = hunk;
    const own = byPlace.get(`${from}:${to}`);
    const text = theirText.slice(start, end);
    if (own === undefined) return withoutRemoved(hunk, removed);
    const isLines = from === to && /[\r\n]/.test(text);
    const isShared =
      own === text || (isLines && (own.startsWith(text) || own.endsWith(text)));
    return isShared ? [] : [hunk];
  });
}

/** A replaced part of which `ours` has already removed something, as replaced parts beside that. */
function withoutRemoved(hunk: Hunk, removed: Hunk[]): Hunk[] {
  const parts: Hunk[] = [];
  let { from, start } = hunk;
  const add = (to: number) => {
    if (to === from) return;
    // The first part takes the whole new text.
    parts.push({ from, to, start, end: hunk.end });
    start = hunk.end;
  };
  for (const gone of removed) {
    if (gone.from < hunk.from || gone.to > hunk.to) continue;
    add(gone.from);
    from = gone.to;
  }
  if (from === hunk.from) return [hunk];
  add(hunk.to);
  // New text in place of what is gone altogether has nowhere to go.
  return start === hunk.end ? parts : [hunk];
}
