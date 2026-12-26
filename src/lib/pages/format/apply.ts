/** Changed Markdown of a page to its new state. */

import { listChanges, type Change } from "./changes";
import { findLosses, type Loss } from "./losses";
import { Matcher } from "./match";
import { buildTree, descendants, type Item, type Keys } from "./match-tree";
import { markdownToPage, type ReadResult } from "./read";
import type { Note } from "./read-context";
import { rebuild } from "./rebuild";
import { childPlace, isBlockAt, isObject, type Place } from "./schema";
import { FORMAT_VERSION, type Page, type UnknownNode } from "./types";
import { checkPage, type Issue, type SchemaName } from "./validate";
import { isPlaceholder } from "./write";

/** Neighbouring blocks of one parent. */
export interface PageRange {
  /** The node in whose `content` they stand, `[]` for the page, such as `["content", 3]`. */
  path: (string | number)[];
  /** Index of the first one, and that behind the last one. Both are the same to insert something. */
  from: number;
  to: number;
}

export interface ChangeInput {
  /** The state whose Markdown was changed. */
  base: Page;
  /** Of the whole page, or of the blocks in `range` only. */
  markdown: string;
  range?: PageRange;
  /** ID of the heading of a replaced section. A heading in front of the new blocks keeps it, so its address stays. */
  keepId?: string;
  allowLoss?: Loss[] | "all";
  schema?: SchemaName;
}

export type ChangeError =
  /** The Markdown exceeds a limit of the reader. */
  | Extract<ReadResult, { ok: false }>["error"]
  /** The stored page is not valid or has a newer format, so nothing can be written to it. */
  | { code: "invalid_base"; issues: Issue[] }
  | { code: "newer_format" }
  /** `::unsupported` with an ID that the page has no such block for. */
  | { code: "unknown_placeholder"; placeholders: { id: string | null }[] }
  /** The new state breaks a limit or a rule of the format. */
  | { code: "invalid_result"; issues: Issue[] }
  /** `losses` has those that were not allowed. */
  | { code: "content_would_be_lost"; losses: Loss[]; unusedAllowances: Loss[] };

export type ChangeResult =
  | {
      ok: true;
      page: Page;
      changes: Change[];
      /** What was lost with permission. */
      losses: Loss[];
      unusedAllowances: Loss[];
      notes: Note[];
      omittedNotes: number;
    }
  | { ok: false; error: ChangeError };

/**
 * Blocks whose Markdown is the same come from `base` as they are, with their ID. Changed and moved ones keep their ID.
 * Nothing that Markdown shows only as a directive goes missing without being named in `allowLoss`.
 */
export function applyMarkdown(input: ChangeInput): ChangeResult {
  const { base, markdown, schema = "page", allowLoss = [] } = input;
  const failed = (error: ChangeError): ChangeResult => ({ ok: false, error });
  if (base.formatVersion > FORMAT_VERSION)
    return failed({ code: "newer_format" });
  const valid = checkPage(base, schema);
  if (!valid.ok) return failed({ code: "invalid_base", issues: valid.issues });
  const read = markdownToPage(markdown, schema);
  if (!read.ok) return failed(read.error);

  const range = input.range ?? {
    path: [],
    from: 0,
    to: base.content?.length ?? 0,
  };
  const nodes = blocksIn(base, range);
  const keys: Keys = new Map();
  const before = buildTree(nodes, keys);
  const draft = buildTree(read.page.content ?? [], keys, true);
  const ids = collectIds(base);
  const used = new Set(ids.keys());
  const own = byId(before);
  for (const id of own.keys()) ids.delete(id);
  const matches = new Matcher({
    base: before,
    draft,
    keys,
    schema,
    outside: ids,
  });
  if (matches.unknown.length > 0) {
    const placeholders = matches.unknown.map(({ id = null }) => ({ id }));
    return failed({ code: "unknown_placeholder", placeholders });
  }

  const content = keepHeadingId(rebuild(draft, matches, used), input.keepId);
  const page = replaceBlocks(base, range, content);
  const check = checkPage(page, schema);
  if (!check.ok)
    return failed({ code: "invalid_result", issues: check.issues });

  const after = buildTree(content, keys);
  const losses = findLosses(before, after, byId(after), markdown);
  const { refused, unusedAllowances } = compareLosses(losses, allowLoss);
  if (refused.length > 0) {
    const code = "content_would_be_lost";
    return failed({ code, losses: refused, unusedAllowances });
  }
  return {
    ok: true,
    page,
    changes: listChanges(before, after, own),
    losses,
    unusedAllowances,
    notes: read.notes,
    omittedNotes: read.omittedNotes,
  };
}

function keepHeadingId(content: UnknownNode[], id: string | undefined) {
  const [first, ...rest] = content;
  if (id === undefined || first?.type !== "heading") return content;
  // The heading may stand further down, with a new one in front of it.
  if (content.some((node) => node.attrs?.id === id)) return content;
  return [{ ...first, attrs: { ...first.attrs, id } }, ...rest];
}

function compareLosses(losses: Loss[], allowed: Loss[] | "all") {
  if (allowed === "all") return { refused: [], unusedAllowances: [] };
  const keyOf = ({ id, kind }: Loss) => JSON.stringify([id, kind]);
  const isAllowed = new Set(allowed.map(keyOf));
  const isLost = new Set(losses.map(keyOf));
  return {
    refused: losses.filter((loss) => !isAllowed.has(keyOf(loss))),
    unusedAllowances: allowed.filter((loss) => !isLost.has(keyOf(loss))),
  };
}

function byId(root: Item): Map<string, Item> {
  const result = new Map<string, Item>();
  for (const item of descendants(root)) if (item.id) result.set(item.id, item);
  return result;
}

/** Every ID of the page, those in unknown blocks included. Only blocks that Markdown just names come with their node. */
function collectIds(page: Page): Map<string, UnknownNode | null> {
  const ids = new Map<string, UnknownNode | null>();
  const visit = (nodes: unknown[], place: Place) => {
    for (const node of nodes) {
      if (!isObject(node) || typeof node.type !== "string") continue;
      const known = node as unknown as UnknownNode;
      const isNamed = place === "block" && isPlaceholder(known);
      if (isBlockAt(node, place) && typeof known.attrs?.id === "string") {
        ids.set(known.attrs.id, isNamed ? known : null);
      }
      if (Array.isArray(node.content)) {
        visit(node.content, isNamed ? "opaque" : childPlace(node, place));
      }
    }
  };
  visit(page.content ?? [], "block");
  return ids;
}

function blocksIn(page: Page, { path, from, to }: PageRange): UnknownNode[] {
  const parent = path.reduce<unknown>(
    (node, key) =>
      node instanceof Object && Object.hasOwn(node, key)
        ? node[key as never]
        : undefined,
    page,
  );
  const content = isObject(parent) ? (parent.content ?? []) : undefined;
  if (!Array.isArray(content) || from < 0 || from > to || to > content.length) {
    throw new RangeError("The page has no such range of blocks.");
  }
  return content.slice(from, to);
}

function replaceBlocks(
  page: Page,
  { path, from, to }: PageRange,
  blocks: UnknownNode[],
): Page {
  const replace = (
    node: unknown,
    [key, ...rest]: PageRange["path"],
  ): unknown => {
    if (key !== undefined) {
      const copy = Array.isArray(node) ? node.slice() : { ...(node as object) };
      copy[key as never] = replace(copy[key as never], rest) as never;
      return copy;
    }
    const { content: old = [], ...parent } = node as { content?: unknown[] };
    const content = old.toSpliced(from, to - from, ...blocks);
    return { ...parent, ...(content.length > 0 && { content }) };
  };
  return replace(page, path) as Page;
}
