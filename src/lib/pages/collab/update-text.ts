/**
 * Changes the text of one block word by word. What stays is not touched, so that it merges with what others write in
 * the same text at the same time.
 */

import { diffArrays } from "diff";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import type { UnknownNode } from "../format/types";
import {
  createText,
  createTypes,
  digestOf,
  toFormats,
  type Delta,
  type YNode,
} from "./state";

/** Beyond this two texts are not compared word by word, and all between their common start and end is replaced. */
export const MAX_DIFFERENCES = 1_000;

/** Neighbouring characters with the same marks, or one inline object, which counts as one character. */
export interface Run {
  from: number;
  to: number;
  text?: string;
  formats?: Record<string, unknown>;
  marks?: UnknownNode["marks"];
  node?: UnknownNode;
}
/** A text or inline object of the document and where it began before the change. */
interface Span {
  type: YNode;
  from: number;
  to: number;
}
/** `null` for a part that stays. */
export interface Part {
  was: [number, number];
  is: [number, number] | null;
  at: number;
}

export interface TextWatcher {
  /** Characters were added to this text, or behind this element. */
  written(type: YNode): void;
  /** An inline object is about to go. */
  removed(node: UnknownNode, element: Y.XmlElement): void;
}

/** Returns the number of words that differed. */
export function updateText(
  parent: Y.XmlElement,
  nodeOf: (element: Y.XmlElement) => UnknownNode,
  content: UnknownNode[],
  watcher: TextWatcher,
  limit: number,
): number {
  const spans: Span[] = [];
  const before: Run[] = [];
  let end = 0;
  for (const type of parent.toArray() as YNode[]) {
    const from = end;
    if (type instanceof Y.XmlText) {
      for (const { insert, attributes = {} } of type.toDelta() as Delta) {
        const to = end + insert.length;
        before.push({ from: end, to, text: insert, formats: attributes });
        end = to;
      }
    } else {
      before.push({ from: end, to: ++end, node: nodeOf(type) });
    }
    spans.push({ type, from, to: end });
  }

  const after = toRuns(content);
  const [wasText, isText] = [flatten(before), flatten(after)];
  const compared = compareWords(before, after, limit);
  const parts = compared.parts.flatMap((part) =>
    part.is ? trim(part, wasText, isText) : part,
  );
  // From the end, so that every place before stays where it was.
  for (const { was, is, at } of parts.reverse()) {
    if (is) {
      remove(spans, was, parent, nodeOf, watcher);
      insert(spans, was[0], cut(after, is), parent, watcher);
    } else {
      format(spans, before, after, was, at - was[0]);
    }
  }
  return compared.differences;
}

export function toRuns(content: UnknownNode[]): Run[] {
  let end = 0;
  return content.map((node) => {
    const from = end;
    if (node.type !== "text") return { from, to: ++end, node };
    end += node.text!.length;
    const { text, marks } = node;
    return { from, to: end, text, marks, formats: toFormats(marks) };
  });
}

/** What stays and what is replaced, in whole words. With more differences than `limit` everything is. */
export function compareWords(
  before: Run[],
  after: Run[],
  limit: number,
): { parts: Part[]; differences: number } {
  const [a, b] = [toTokens(before), toTokens(after)];
  const patch = diffArrays(a, b, { maxEditLength: limit }) ?? [
    { value: a, removed: true, added: false },
    { value: b, removed: false, added: true },
  ];
  const parts: Part[] = [];
  let [left, right, differences] = [0, 0, 0];
  let open: Part | undefined;
  for (const { value, added, removed } of patch) {
    const length = value.reduce((sum, token) => sum + lengthOf(token), 0);
    if (!added && !removed) {
      open = undefined;
      parts.push({ was: [left, left + length], is: null, at: right });
    } else {
      if (!open) {
        open = { was: [left, left], is: [right, right], at: right };
        parts.push(open);
      }
      differences += value.length;
      if (removed) open.was[1] += length;
      else open.is![1] += length;
    }
    if (!added) left += length;
    if (!removed) right += length;
  }
  return { parts, differences };
}

/** Common characters at both ends of a change stay as well. */
function trim(part: Part, wasText: string, isText: string): Part[] {
  const [a, b] = [wasText.slice(...part.was), isText.slice(...part.is!)];
  const limit = Math.min(a.length, b.length);
  let start = 0;
  while (start < limit && a[start] === b[start] && a[start] !== OBJECT) start++;
  // Yjs damages a character it has to split in the middle.
  if (start > 0 && isHigh(a.charCodeAt(start - 1))) start--;
  let rest = 0;
  while (
    rest < limit - start &&
    a.at(-1 - rest) === b.at(-1 - rest) &&
    a.at(-1 - rest) !== OBJECT
  ) {
    rest++;
  }
  if (rest > 0 && isLow(a.charCodeAt(a.length - rest))) rest--;

  const [was, is] = [part.was, part.is!];
  const kept = (from: number, at: number, length: number): Part[] =>
    length > 0 ? [{ was: [from, from + length], is: null, at }] : [];
  return [
    ...kept(was[0], is[0], start),
    {
      was: [was[0] + start, was[1] - rest],
      is: [is[0] + start, is[1] - rest],
      at: is[0] + start,
    },
    ...kept(was[1] - rest, is[1] - rest, rest),
  ];
}
const isHigh = (code: number) => code >= 0xd800 && code < 0xdc00;
const isLow = (code: number) => code >= 0xdc00 && code < 0xe000;

/** Stands for an inline object in a flat text. */
const OBJECT = "\uFFFC";
const flatten = (runs: Run[]) => runs.map((run) => run.text ?? OBJECT).join("");

/** Words and single other characters. An object starts with a character that no text has. */
function toTokens(runs: Run[]): string[] {
  const tokens: string[] = [];
  let text = "";
  const flush = () => {
    const words = text.match(/[\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]/gu) ?? [];
    for (const word of words) tokens.push(word);
    text = "";
  };
  for (const run of runs) {
    if (run.node) {
      flush();
      tokens.push(`\0${digestOf(run.node)}`);
    } else text += run.text;
  }
  flush();
  return tokens;
}
const lengthOf = (token: string) => (token[0] === "\0" ? 1 : token.length);

/** The parts of the runs between two places. */
export function cut(runs: Run[], [from, to]: [number, number]): Run[] {
  if (from === to) return [];
  return runs
    .filter((run) => run.from < to && run.to > from)
    .map((run) => ({
      ...run,
      from: Math.max(run.from, from),
      to: Math.min(run.to, to),
      text: run.text?.slice(Math.max(0, from - run.from), to - run.from),
    }));
}

function remove(
  spans: Span[],
  [from, to]: [number, number],
  parent: Y.XmlElement,
  nodeOf: (element: Y.XmlElement) => UnknownNode,
  watcher: TextWatcher,
) {
  for (let index = spans.length - 1; index >= 0; index--) {
    const span = spans[index]!;
    if (span.from >= to || span.to <= from) continue;
    if (span.type instanceof Y.XmlText) {
      // An emptied text stays, because someone may be writing in it.
      const start = Math.max(from, span.from);
      span.type.delete(start - span.from, Math.min(to, span.to) - start);
    } else {
      watcher.removed(nodeOf(span.type), span.type);
      parent.delete(index, 1);
    }
  }
}

function insert(
  spans: Span[],
  at: number,
  runs: Run[],
  parent: Y.XmlElement,
  watcher: TextWatcher,
) {
  if (runs.length === 0) return;
  const next = spans.findIndex(({ from }) => from >= at);
  const index = next < 0 ? spans.length : next;
  const left = spans[index - 1];
  const right = parent.get(index) as YNode | undefined;
  // Copies, because Yjs adds to the attributes it is given.
  const toDelta = (list: Run[]): Delta =>
    list.map(({ text, formats }) => ({
      insert: text!,
      attributes: { ...formats },
    }));
  const write = (text: Y.XmlText, offset: number, delta: Delta) => {
    text.applyDelta([...(offset > 0 ? [{ retain: offset }] : []), ...delta]);
    watcher.written(text);
  };

  const firstObject = runs.findIndex(({ node }) => node);
  if (firstObject < 0) {
    if (left?.type instanceof Y.XmlText) {
      write(left.type, at - left.from, toDelta(runs));
    } else if (right instanceof Y.XmlText) write(right, 0, toDelta(runs));
    else parent.insert(index, [createText(toDelta(runs))]);
    return;
  }

  const lastObject = runs.findLastIndex(({ node }) => node);
  let head = runs.slice(0, firstObject);
  let tail = toDelta(runs.slice(lastObject + 1));
  if (left?.type instanceof Y.XmlText) {
    // Only a text can be followed by an object, so what stands behind it moves to a text of its own.
    const offset = at - left.from;
    const length = left.type.length - offset;
    if (length > 0) {
      tail = [...tail, ...restOf(left.type.toDelta() as Delta, offset)];
      left.type.delete(offset, length);
    }
    if (head.length > 0) write(left.type, offset, toDelta(head));
    head = [];
  }
  if (tail.length > 0 && right instanceof Y.XmlText) {
    write(right, 0, tail);
    tail = [];
  }
  const middle: YNode[] = [];
  let texts: Run[] = head;
  for (const run of [...runs.slice(firstObject, lastObject + 1), null]) {
    if (run && !run.node) texts.push(run);
    else {
      if (texts.length > 0) middle.push(createText(toDelta(texts)));
      if (run) middle.push(...createTypes([run.node]));
      texts = [];
    }
  }
  if (tail.length > 0) middle.push(createText(tail));
  parent.insert(index, middle);
}

function restOf(delta: Delta, offset: number): Delta {
  let from = 0;
  return delta.flatMap(({ insert, attributes }) => {
    const text = insert.slice(Math.max(0, offset - from));
    from += insert.length;
    return text ? [{ insert: text, attributes }] : [];
  });
}

/** Changes the marks of characters that stay, `shift` is how much further on they stand now. */
function format(
  spans: Span[],
  before: Run[],
  after: Run[],
  [from, to]: [number, number],
  shift: number,
) {
  for (const old of cut(before, [from, to])) {
    if (!old.formats) continue;
    const span = spans.find(
      ({ type, ...it }) =>
        type instanceof Y.XmlText && it.from <= old.from && it.to >= old.to,
    )!;
    for (const run of cut(after, [old.from + shift, old.to + shift])) {
      const change: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(run.formats!)) {
        if (!isSame(old.formats[key], value)) {
          change[key] = value;
        }
      }
      for (const key of Object.keys(old.formats)) {
        if (!Object.hasOwn(run.formats!, key)) change[key] = null;
      }
      if (Object.keys(change).length > 0) {
        const start = run.from - shift - span.from;
        (span.type as Y.XmlText).format(start, run.to - run.from, change);
      }
    }
  }
}
/** An editor also writes the attributes that have no value. */
const isSame = (a: unknown, b: unknown) =>
  a !== undefined && isDeepStrictEqual(withoutNulls(a), withoutNulls(b));
const withoutNulls = (value: unknown) =>
  Object.fromEntries(
    Object.entries(value as object).filter(([, it]) => it !== null),
  );
