/**
 * What Markdown shows only as a directive and what is missing after a change. This compares the two states and not how
 * their blocks were matched, so it also finds what the matching got wrong.
 */

import { lostMarks, MarkedTexts } from "./losses-marks";
import { descendants, textsOf, type Item } from "./match-tree";
import { describeTable } from "./table";
import { PLACEHOLDER, type TableCell } from "./types";

export const LOSS_KINDS = [
  /** The block itself. A single column counts as `columns`. */
  "image",
  "file",
  "database",
  "bookmark",
  "callout",
  "details",
  "columns",
  "unsupported",
  /** An attribute of such a block that has no value any more, such as the width of an image. */
  "attributes",
  /** Color, background or alignment of a paragraph or heading. */
  "style",
  /** Header, widths or single cells of a table. */
  "table",
  "reference",
  "weblink",
  "mention",
  "underline",
  "color",
] as const;
export type LossKind = (typeof LOSS_KINDS)[number];

/** `id` is that of the block before the change, `null` for a block of an unknown type without one. */
export interface Loss {
  id: string | null;
  kind: LossKind;
}

const BLOCK_KINDS = new Set<string>([
  "image",
  "file",
  "database",
  "bookmark",
  "callout",
  "details",
  "columns",
  PLACEHOLDER,
]);
/** Values that exist on their own. The others name what the block stands for. */
const OPTIONAL = ["alt", "caption", "width", "align", "icon", "title", "view"];
const STYLE = ["color", "background", "align"];

/** One entry for each block and kind, in document order. `after` has the blocks of `result` by their ID. */
export function findLosses(
  base: Item,
  result: Item,
  after: Map<string, Item>,
  markdown: string,
): Loss[] {
  const baseItems = descendants(base);
  const resultItems = descendants(result);
  const objects = missingObjects(baseItems, resultItems);
  const marked = new MarkedTexts(baseItems, resultItems);
  const nameless = countNameless(resultItems);
  let notes: Set<string> | undefined;

  const losses: Loss[] = [];
  for (const b of baseItems) {
    const r = after.get(b.id ?? "");
    const kinds = new Set<LossKind>();
    if (b.id === undefined) {
      const left = nameless.get(b.own) ?? 0;
      if (left === 0) kinds.add("unsupported");
      nameless.set(b.own, left - 1);
    } else if (BLOCK_KINDS.has(b.type)) {
      if (r?.type !== b.type) kinds.add(b.type as LossKind);
      else if (hasLess(b, r, OPTIONAL)) kinds.add("attributes");
      if (b.type === "callout" && r?.type === "callout") {
        // Without a readable kind a callout is a note, which only counts as a change if the Markdown says so.
        const isNote = r.node.attrs?.kind === "note";
        if (isNote && b.node.attrs?.kind !== "note") {
          notes ??= findNotes(markdown);
          if (!notes.has(b.id)) kinds.add("attributes");
        }
      }
    } else if (b.type === "column") {
      const isWhole = after.get(b.parent!.id!)?.type === "columns";
      if (isWhole && r?.type !== "column") kinds.add("columns");
      else if (isWhole && hasLess(b, r, OPTIONAL)) kinds.add("attributes");
    } else if (b.type === "table") {
      if (hasLessTable(b, r)) kinds.add("table");
    } else if (b.type === "paragraph" || b.type === "heading") {
      if (hasLess(b, r, STYLE)) kinds.add("style");
    }
    for (const kind of lostObjects(b, r, objects)) kinds.add(kind);
    for (const kind of lostMarks(b, r, marked)) kinds.add(kind);
    for (const kind of kinds) losses.push({ id: b.id ?? null, kind });
  }
  return losses;
}

function hasLess(b: Item, r: Item | undefined, names: string[]): boolean {
  const [was, is] = [b.node.attrs ?? {}, r?.node.attrs ?? {}];
  return names.some(
    (name) => was[name] !== undefined && is[name] === undefined,
  );
}

function countNameless(items: Item[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { id, own } of items) {
    if (id === undefined) counts.set(own, (counts.get(own) ?? 0) + 1);
  }
  return counts;
}

/** IDs in the lines that open a callout as a note. */
function findNotes(markdown: string): Set<string> {
  const lines = markdown
    .split(/\r\n?|\n/)
    .filter((line) => /:::callout.*\bkind\s*=\s*["']?note\b/.test(line));
  return new Set(
    lines.flatMap((line) => line.match(/[a-z][a-z\d]{11}/g) ?? []),
  );
}

function hasLessTable(b: Item, r: Item | undefined): boolean {
  const is = countTable(r?.type === "table" ? r : undefined);
  return [...countTable(b)].some(
    ([name, count]) => count > (is.get(name) ?? 0),
  );
}

/** How often a table says something that only its directive can say. */
function countTable(table: Item | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  const rows = table?.children.map(
    ({ node }) => (node.content ?? []) as TableCell[],
  );
  if (!rows?.length) return counts;
  const { header, widths, cells } = describeTable(rows).attributes;
  if (header) add("header");
  for (const width of widths?.split(",") ?? [])
    if (width !== "auto") add("width");
  for (const cell of cells?.split(" ") ?? []) {
    add(cell.slice(cell.indexOf(":"), cell.indexOf("=")));
  }
  return counts;
}

type ObjectKind = "reference" | "weblink" | "mention";

/** What an object points to, with its kind in front. */
function objectsOf(item: Item | undefined): string[] {
  if (!item) return [];
  return textsOf(item).flatMap((nodes) =>
    nodes.flatMap((node) => {
      switch (node.type) {
        case "reference":
          return [`reference ${node.attrs.kind} ${node.attrs.target}`];
        case "mention":
          return [`mention ${node.attrs.account}`];
        case "weblink": {
          const name = `weblink ${node.attrs.href}`;
          return node.attrs.title ? [name, `${name} title`] : [name];
        }
        default:
          return [];
      }
    }),
  );
}

function count(names: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/** Objects that the whole page has less often than before. Others were moved at most. */
function missingObjects(base: Item[], result: Item[]): Set<string> {
  const is = count(result.flatMap(objectsOf));
  const was = count(base.flatMap(objectsOf));
  return new Set(
    [...was]
      .filter(([name, n]) => n > (is.get(name) ?? 0))
      .map(([name]) => name),
  );
}

function lostObjects(
  b: Item,
  r: Item | undefined,
  missing: Set<string>,
): ObjectKind[] {
  if (missing.size === 0 || b.own === r?.own) return [];
  const is = count(objectsOf(r));
  return [...count(objectsOf(b))]
    .filter(([name, n]) => missing.has(name) && n > (is.get(name) ?? 0))
    .map(([name]) => name.split(" ")[0] as ObjectKind);
}
