/**
 * The exact Markdown of a text whose blocks may have changed since. What nobody changed keeps every character, and
 * reading the result always gives the blocks.
 */

import { canonical, sortedJson } from "../format/canonical";
import { commonSequence } from "../format/match-sequence";
import type { SourcePlace } from "../format/read";
import { isObject } from "../format/schema";
import type { Page, UnknownNode } from "../format/types";
import { pageToMarkdown } from "../format/write";
import type { TitleKind } from "../format/write-inline";
import { readMarkdownText } from "./read-text";
import { diffText, numberAll } from "./text-diff";
import { respell, type Spelling } from "./text-respell";

interface Blocks {
  nodes: UnknownNode[];
  /** Equal for equal blocks, whatever their IDs. */
  keys: string[];
}
type ReadBlocks = Blocks & { places: SourcePlace[] | null };
interface Edit {
  from: number;
  to: number;
  text: string;
}

/** The best first. If none of them reads as it should, canonical Markdown does. */
const SPELLINGS: Spelling[] = [
  { keepNumbers: true, usePrefixes: true },
  { keepNumbers: false, usePrefixes: true },
  { keepNumbers: false, usePrefixes: false },
  { keepNumbers: false, usePrefixes: false, swapMarks: true },
];

/** `text` is the last known Markdown, from which `page` may differ by now. */
export function writeText(text: string, page: Page): string {
  const read = readText(text);
  const next = toBlocks(page);
  if (isEqual(read, next)) return text;
  for (const patch of PATCHES) {
    const edits = patch(text, read, next);
    const result = edits && applyEdits(text, edits);
    if (result != null && readsAs(result, next)) return result;
  }
  return toMarkdown(next.nodes);
}

/** Whether these are the blocks of the text. */
export const isTextOf = (text: string, page: Page): boolean =>
  readsAs(text, toBlocks(page));

function readText(text: string): ReadBlocks {
  const { page, places } = readMarkdownText(text, "text");
  return { ...toBlocks(page), places };
}

function toBlocks(page: Page): Blocks {
  const { content = [] } = canonical(page);
  const nodes = content as UnknownNode[];
  return { nodes, keys: nodes.map((node) => sortedJson(withoutIds(node))) };
}

function withoutIds(node: UnknownNode): UnknownNode {
  const { attrs = {}, content, ...rest } = node;
  const kept = Object.entries(attrs).filter(([name]) => name !== "id");
  return {
    ...rest,
    ...(kept.length > 0 && { attrs: Object.fromEntries(kept) }),
    ...(content && {
      content: content.map((child) =>
        isObject(child) ? withoutIds(child as unknown as UnknownNode) : child,
      ),
    }),
  };
}

const isEqual = (a: Blocks, b: Blocks) =>
  a.keys.length === b.keys.length &&
  a.keys.every((key, index) => key === b.keys[index]);
const readsAs = (text: string, blocks: Blocks) =>
  isEqual(readText(text), blocks);

/** The text is the same for all its readers, so it names no title and nobody's access, only the kind. */
export const KIND_LABELS: Partial<Record<TitleKind, string>> = {
  page: "Seite",
  task: "Aufgabe",
  project: "Projekt",
  teamspace: "Teamspace",
  file: "Datei",
  account: "Person",
};
const toMarkdown = (content: UnknownNode[]) =>
  pageToMarkdown(
    { formatVersion: 1, type: "doc", content },
    (kind) => KIND_LABELS[kind],
  );
const slice = ({ nodes, keys }: Blocks, from: number, to: number): Blocks => ({
  nodes: nodes.slice(from, to),
  keys: keys.slice(from, to),
});

/** The text as it is read, to which all places belong. */
const toSource = (text: string) =>
  text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/** Edits are in the source, with line feeds. Everything between them stays as it is in the text. */
function applyEdits(text: string, edits: Edit[]): string {
  const ending = /\r\n?|\n/.exec(text)?.[0] ?? "\n";
  const places: number[] = [];
  let at = text.startsWith("\uFEFF") ? 1 : 0;
  for (; at < text.length; at++) {
    places.push(at);
    if (text[at] === "\r" && text[at + 1] === "\n") at++;
  }
  places.push(text.length);
  let result = "";
  let done = 0;
  for (const { from, to, text: added } of edits) {
    result += text.slice(done, places[from]);
    result += added.replaceAll("\n", ending);
    done = places[to]!;
  }
  return result + text.slice(done);
}

/** Of a part of the source, as small as possible. */
function toEdits(from: number, before: string, after: string): Edit[] {
  return diffText(before, after).map((hunk) => ({
    from: from + hunk.from,
    to: from + hunk.to,
    text: after.slice(hunk.start, hunk.end),
  }));
}

type Patch = (text: string, read: ReadBlocks, next: Blocks) => Edit[] | null;

/** A text that could not be read stands in one code block. */
const patchCode: Patch = (text, read, next) => {
  const [code] = next.nodes;
  if (read.places || next.nodes.length !== 1 || code!.type !== "codeBlock") {
    return null;
  }
  const textOf = ({ content = [] }: UnknownNode) =>
    (content as UnknownNode[]).map((node) => node.text).join("");
  const source = toSource(text);
  const spelling = { keepNumbers: false, usePrefixes: false };
  const [before, after] = [textOf(read.nodes[0]!), textOf(code!)];
  return toEdits(0, source, respell(before, source, after, spelling));
};

const patchBlocks =
  (options: GapOptions): Patch =>
  (text, read, next) =>
    read.places && patchGaps(toSource(text), read, read.places, next, options);

interface GapOptions {
  /** Without it changed blocks become canonical. */
  isSpelled: boolean;
  /** What is new can depend on what stands beside it: two lists need different marks. */
  isWide: boolean;
}
/** The best first. */
const PATCHES: Patch[] = [
  patchCode,
  patchBlocks({ isSpelled: true, isWide: false }),
  patchBlocks({ isSpelled: false, isWide: false }),
  patchBlocks({ isSpelled: true, isWide: true }),
  patchBlocks({ isSpelled: false, isWide: true }),
];

/** A place in the source with the blocks it gives. */
interface Part extends SourcePlace {
  /** Index of its first block. */
  first: number;
}
/** Neighbouring parts, and the blocks that stand there now. */
interface Gap {
  parts: [number, number];
  blocks: [number, number];
}

function patchGaps(
  source: string,
  read: Blocks,
  places: SourcePlace[],
  next: Blocks,
  { isSpelled, isWide }: GapOptions,
): Edit[] {
  let first = 0;
  const all = places.map((place): Part => {
    // Without the indentation of its first line a place would be moved to the left.
    const from = source.lastIndexOf("\n", place.from - 1) + 1;
    const part = { ...place, from: place.from === 0 ? 0 : from, first };
    first += place.blocks;
    return part;
  });
  const parts = all.filter(({ blocks }) => blocks > 0);
  // They stay, and some text only reads as it did together with them.
  const definitions = all.filter(({ blocks }) => blocks === 0);
  const sourceOf = (list: Part[]) =>
    list.map(({ from, to }) => source.slice(from, to)).join("\n");
  const context = sourceOf(definitions);

  return findGaps(parts, read.keys, next.keys, isWide).flatMap(
    (gap): Edit[] => {
      const [start, end] = gap.parts;
      const now = slice(next, ...gap.blocks);
      if (start === end) {
        const before = source.slice(0, parts[start]?.from).trimEnd().length;
        const from = parts[start]?.from ?? before;
        return [{ from, to: from, text: insertion(source, from, now.nodes) }];
      }
      if (now.nodes.length === 0) {
        return parts.slice(start, end).map((part) => {
          const after = all[all.indexOf(part) + 1];
          if (after) return { from: part.from, to: after.from, text: "" };
          const from = source.slice(0, part.from).trimEnd().length;
          return { from, to: part.to, text: "" };
        });
      }

      const [from, to] = [parts[start]!.from, parts[end - 1]!.to];
      const written = source.slice(from, to);
      const old = parts.slice(start, end);
      const was = read.nodes.slice(
        old[0]!.first,
        old.at(-1)!.first + old.at(-1)!.blocks,
      );
      const [before, after] = [was, now.nodes].map((nodes) =>
        toMarkdown(nodes).replace(/\n$/, ""),
      );
      const inside = definitions.filter((it) => it.from > from && it.to < to);
      /** Whether it reads as it should wherever it stands, and has all that gives no block. */
      const isRight = (result: string) =>
        inside.every((it) => result.includes(sourceOf([it]))) &&
        (end === parts.length
          ? readsAs(join([context, result]), now)
          : // A container or fence that is not closed would also take what follows.
            readsAs(join([context, result, "x"]), {
              nodes: [],
              keys: [...now.keys, ...readText("x").keys],
            }));

      let best: Edit[] | undefined;
      for (const spelling of isSpelled ? SPELLINGS : []) {
        const result = respell(before!, written, after!, spelling);
        if (!isRight(result)) continue;
        const edits = toEdits(from, written, result);
        if (!isWide) return edits;
        // Which of the neighbours gets another mark makes a difference.
        if (!best || countRemoved(edits) < countRemoved(best)) best = edits;
      }
      return best ?? toEdits(from, written, join([after!, sourceOf(inside)]));
    },
  );
}

const join = (texts: string[]) => texts.filter((it) => it).join("\n\n");
const countRemoved = (edits: Edit[]) =>
  edits.reduce((sum, { from, to }) => sum + to - from, 0);

/** New blocks in front of what stands at this place, or behind everything. */
function insertion(source: string, at: number, nodes: UnknownNode[]): string {
  const text = toMarkdown(nodes).replace(/\n$/, "");
  const before = source.slice(0, at);
  const isApart = before.trim() === "" || /\n[ \t]*\n$/.test(before);
  const gap = isApart ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  return gap + text + (source.slice(at).trim() === "" ? "" : "\n\n");
}

function findGaps(
  parts: Part[],
  before: string[],
  after: string[],
  isWide: boolean,
): Gap[] {
  const [keysBefore, keysAfter] = numberAll(before, after);
  const places = new Map(commonSequence(keysBefore!, keysAfter!));
  const gaps: Gap[] = [];
  let open: [number, number] = [0, 0];
  const close = (part: number, block: number) => {
    if (part > open[0] || block > open[1]) {
      gaps.push({ parts: [open[0], part], blocks: [open[1], block] });
    }
  };
  parts.forEach(({ first, blocks }, index) => {
    const at = places.get(first);
    const isKept =
      at !== undefined &&
      Array.from({ length: blocks }).every(
        (_, n) => places.get(first + n) === at + n,
      );
    if (!isKept) return;
    close(index, at);
    open = [index + 1, at + blocks];
  });
  close(parts.length, after.length);
  if (!isWide) return gaps;

  const wide: Gap[] = [];
  for (const { parts: own, blocks } of gaps) {
    const left = parts[own[0] - 1]?.blocks ?? 0;
    const right = parts[own[1]]?.blocks ?? 0;
    const gap: Gap = {
      parts: [Math.max(own[0] - 1, 0), Math.min(own[1] + 1, parts.length)],
      blocks: [blocks[0] - left, blocks[1] + right],
    };
    const last = wide.at(-1);
    if (last && last.parts[1] >= gap.parts[0]) {
      last.parts[1] = gap.parts[1];
      last.blocks[1] = gap.blocks[1];
    } else wide.push(gap);
  }
  return wide;
}
