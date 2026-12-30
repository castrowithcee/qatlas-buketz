/** What differs between two versions of a page, block by block, and how both looked. */

import type { FieldValues } from "@/lib/fields/values";
import { findMoved } from "../format/changes";
import {
  pageToEmbeddedHtml,
  pageToHtml,
  type HtmlOptions,
} from "../format/html";
import { descendants, type Item } from "../format/match-tree";
import type { Page, UnknownNode } from "../format/types";
import type { TitleKind } from "../format/write-inline";
import {
  compareItem,
  createWordFinder,
  type BlockChange,
  type WordFinder,
} from "./compare-block";
import type { RenderInput } from "./output";
import { keyOf } from "./targets";
import { toRuns } from "./update-text";
import { adoptIds, itemsById, treeOf } from "./version-page";

export type VersionSide = {
  number: number;
  title: string;
  /** Of the page. */
  labels: string[];
  type: string;
  customFields: FieldValues;
};
export interface CompareInput {
  from: VersionSide;
  to: VersionSide;
  /** Both as `openPage` gave them. `isMarkdown`: its IDs say nothing, so blocks are found by their content. */
  before: { page: Uint8Array; isMarkdown: boolean };
  after: { page: Uint8Array; isMarkdown: boolean };
  /** The objects the reader may see, any other reads as not available. */
  titles: RenderInput["titles"];
  /** With the HTML of what did not change. */
  unchanged: boolean;
  /** HTML for a page of the interface. */
  embedded: boolean;
}

/**
 * Blocks of the top level in reading order. All `before` in a row are the old state and all `after` the new one, so a
 * moved block has two rows. HTML that is null although the block was there is left out, see `omitted`.
 */
export type ComparisonRow =
  | { change: "unchanged"; count: number; html: string | null }
  | {
      /** `changed` also if only blocks inside are different. */
      change: "added" | "removed" | "moved" | "changed";
      id: string | null;
      type: string;
      before: string | null;
      after: string | null;
      /** This block and those inside. Each change stands in one row, that of the new state if there is one. */
      blocks: BlockChange[];
    };
export interface PageComparison {
  from: VersionSide;
  to: VersionSide;
  /** Null if the title is the same. */
  title: { change: "same" | "added" | "removed"; text: string }[] | null;
  rows: ComparisonRow[];
  /** Rows without HTML because the answer would be too large. */
  omitted: number;
}

/** Characters of HTML in one answer. */
const MAX_HTML = 2_000_000;
/** Gives the answer as JSON in UTF-8. */
export function comparePages(input: CompareInput): Uint8Array<ArrayBuffer> {
  const { from, to } = input;
  let [before, after] = [input.before, input.after].map(({ page }): Page =>
    JSON.parse(new TextDecoder().decode(page)),
  ) as [Page, Page];
  if (input.before.isMarkdown) before = adoptIds(before, after);
  else if (input.after.isMarkdown) after = adoptIds(after, before);

  const words = createWordFinder();
  const title =
    from.title === to.title ? null : compareTitles(from.title, to.title, words);
  const { rows, changes } = compareBlocks(before, after, words);
  const comparison: PageComparison = {
    from,
    to,
    title,
    ...renderRows(rows, changes, input),
  };
  return new TextEncoder().encode(JSON.stringify(comparison));
}

function compareTitles(
  before: string,
  after: string,
  words: WordFinder,
): PageComparison["title"] {
  const [a, b] = [before, after].map((text) =>
    toRuns([{ type: "text", text }]),
  );
  const result: NonNullable<PageComparison["title"]> = [];
  for (const { was, is } of words(a!, b!)) {
    const text = before.slice(...was);
    if (text) result.push({ change: is ? "removed" : "same", text });
    if (is && is[1] > is[0]) {
      result.push({ change: "added", text: after.slice(...is) });
    }
  }
  return result;
}

/** Rows before their HTML is written, with the nodes of the top level. */
type Row =
  | { unchanged: UnknownNode[] }
  | {
      change: "added" | "removed" | "moved" | "changed";
      was?: Item;
      is?: Item;
      blocks: BlockChange[];
    };

function compareBlocks(before: Page, after: Page, words: WordFinder) {
  const [old, now] = [nameAll(treeOf(before)), nameAll(treeOf(after))];
  const [oldById, nowById] = [itemsById(old), itemsById(now)];
  const moved = findMoved(now, oldById);
  /** What `html.ts` shows at a node. */
  const labels = new Map<unknown, string>();
  const blocks = new Map<Item, BlockChange[]>();

  const note = (top: Item, ...changes: BlockChange[]) => {
    const list = blocks.get(top) ?? [];
    blocks.set(top, list);
    list.push(...changes);
  };
  /** Everything in a new or removed block is as well, so only the outermost says it. */
  const label = (item: Item, change: string, others: Map<string, Item>) => {
    const parent = item.parent!;
    if (parent.id === undefined || others.has(parent.id)) {
      labels.set(item.node, change);
    }
  };

  for (const item of descendants(now)) {
    const was = oldById.get(item.id!);
    const { type } = item.node;
    const id = nameOf(item);
    if (!was) {
      label(item, "added", oldById);
      note(topOf(item), {
        id,
        type,
        change: ["added"],
        differs: [],
        attributes: [],
      });
      continue;
    }
    const isMoved = moved.has(item);
    const isChanged = was.own !== item.own;
    if (!isMoved && !isChanged) continue;
    const change: BlockChange["change"] = [];
    if (isMoved) change.push("moved");
    if (isChanged) change.push("changed");
    const details = isChanged
      ? compareItem(was, item, words, labels)
      : { differs: [], attributes: [] };
    for (const { node } of [was, item]) labels.set(node, change.join(" "));
    note(topOf(item), { id, type, change, ...details });
    // The old container has lost something then.
    if (isMoved) note(topOf(was));
  }
  for (const item of descendants(old)) {
    if (nowById.has(item.id!)) continue;
    label(item, "removed", nowById);
    // A block of the top level that stayed has only one row.
    const top = topOf(item);
    const twin = nowById.get(top.id!);
    note(twin?.parent === now && !moved.has(twin) ? twin : top, {
      id: nameOf(item),
      type: item.node.type,
      change: ["removed"],
      differs: [],
      attributes: [],
    });
  }

  const rows: Row[] = [];
  const add = (
    change: "removed" | "moved" | "added",
    row: { was: Item } | { is: Item },
    item: Item,
  ) => rows.push({ change, ...row, blocks: blocks.get(item) ?? [] });
  let next = 0;
  let added: Item[] = [];
  /** What went before stands in front of what came. */
  const flush = (until: number) => {
    for (const was of old.children.slice(next, until)) {
      add(nowById.has(was.id!) ? "moved" : "removed", { was }, was);
    }
    for (const is of added) {
      add(oldById.has(is.id!) ? "moved" : "added", { is }, is);
    }
    added = [];
    next = until + 1;
  };
  for (const is of now.children) {
    const was = oldById.get(is.id!);
    if (!was || moved.has(is)) {
      added.push(is);
      continue;
    }
    flush(was.index);
    const inside = blocks.get(is);
    const last = rows.at(-1);
    if (inside || blocks.has(was)) {
      rows.push({ change: "changed", was, is, blocks: inside ?? [] });
    } else if (last && "unchanged" in last) last.unchanged.push(is.node);
    else rows.push({ unchanged: [is.node] });
  }
  flush(old.children.length);
  return { rows, changes: labels };
}

const topOf = (item: Item): Item =>
  item.parent?.parent ? topOf(item.parent) : item;

/** Stands in front of the names that `nameAll` gives, an ID never has it. */
const NAMELESS = "\0";
const nameOf = ({ id }: Item) => (id!.startsWith(NAMELESS) ? null : id!);

/** Unknown blocks may have no ID. The same one is the one with the same content then. */
function nameAll(root: Item): Item {
  const counts = new Map<string, number>();
  for (const item of descendants(root)) {
    if (item.id !== undefined) continue;
    const count = counts.get(item.own) ?? 0;
    counts.set(item.own, count + 1);
    item.id = `${NAMELESS}${item.own}${count}`;
  }
  return root;
}

function renderRows(
  rows: Row[],
  changes: ReadonlyMap<unknown, string>,
  { titles, unchanged, embedded }: CompareInput,
): Pick<PageComparison, "rows" | "omitted"> {
  const known = new Map(titles.map((it) => [keyOf(it), it]));
  const find = (kind: TitleKind, id: string) => known.get(keyOf({ kind, id }));
  const options: HtmlOptions = {
    titles: (kind, id) => find(kind, id)?.title,
    href: (kind, id) => find(kind, id)?.href,
    symbols: embedded ? (kind, id) => find(kind, id)?.symbol : undefined,
    changes,
  };
  let left = MAX_HTML;
  let omitted = 0;
  /** All of them or none. */
  const render = (...sides: (UnknownNode[] | null)[]): (string | null)[] => {
    const html = sides.map((content) => {
      if (!content || left <= 0) return null;
      const page = { type: "doc", content };
      return embedded
        ? pageToEmbeddedHtml(page, options).html
        : pageToHtml(page, options);
    });
    const size = html.reduce((sum, it) => sum + (it?.length ?? 0), 0);
    if (left > 0 && size <= left) {
      left -= size;
      return html;
    }
    left = 0;
    omitted++;
    return sides.map(() => null);
  };

  // What changed first, because that is what the answer is about.
  const result = rows.map((row): ComparisonRow => {
    if ("unchanged" in row) {
      const count = row.unchanged.length;
      return { change: "unchanged", count, html: null };
    }
    const { change, was, is, blocks } = row;
    const [before, after] = render(
      was ? [was.node] : null,
      is ? [is.node] : null,
    ) as [string | null, string | null];
    const item = (is ?? was)!;
    const { type } = item.node;
    return { change, id: nameOf(item), type, before, after, blocks };
  });
  if (unchanged) {
    rows.forEach((row, index) => {
      if (!("unchanged" in row)) return;
      const [html] = render(row.unchanged) as [string | null];
      Object.assign(result[index]!, { html });
    });
  }
  return { rows: result, omitted };
}
