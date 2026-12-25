import type { Nodes } from "mdast";
import { fileAttribute, listTargets } from "@/lib/pages/collab/targets";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import { NODES, isObject } from "@/lib/pages/format/schema";
import { parseInstanceAddress, type LinkTarget } from "./address";

/** What a text names. */

/**
 * The objects of this instance that the links of a Markdown text show, each once. Code holds no
 * links, and neither do images. A text beyond the limits that keep parsing fast has none.
 */
export function findDescriptionLinks(
  markdown: string,
  instance: URL,
): LinkTarget[] {
  const addresses: string[] = [];
  const definitions = new Map<string, string>();
  const references: string[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "link") addresses.push(node.url);
    if (node.type === "linkReference") references.push(node.identifier);
    // The first definition of a label counts.
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    if ("children" in node) node.children.forEach(visit);
  };
  try {
    visit(parseMarkdown(markdown.replace(/\r\n?/g, "\n")));
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    return [];
  }
  for (const identifier of references) {
    const url = definitions.get(identifier);
    if (url !== undefined) addresses.push(url);
  }
  const found = new Map<string, LinkTarget>();
  for (const address of addresses) {
    const target = parseInstanceAddress(address, instance);
    if (target) found.set(`${target.kind} ${target.id}`, target);
  }
  return [...found.values()];
}

export type BlockReference = LinkTarget & { block: string };

/** The addresses behind a node: its own, and those of the links it is marked with. */
function* addressesOf(node: Record<string, unknown>): Generator<string> {
  const { type, attrs, marks } = node;
  const holders: unknown[] = [
    ...(type === "weblink" || type === "bookmark" ? [attrs] : []),
    ...(Array.isArray(marks) ? marks : []).map((mark: unknown) =>
      isObject(mark) && mark.type === "link" ? mark.attrs : null,
    ),
  ];
  for (const holder of holders) {
    if (isObject(holder) && typeof holder.href === "string") yield holder.href;
  }
}

/**
 * The pages, tasks and projects that the blocks of a page name with a reference or a bookmark, and
 * the boards that they show or link to, each with the id of the nearest block around it. Unknown blocks are
 * left out, like in listTargets.
 */
export function listBlockReferences(
  content: unknown[],
  instance: URL,
): BlockReference[] {
  const attributes = NODES.get("reference")!.attrs!;
  const found = new Map<string, BlockReference>();
  const visit = (node: unknown, around: string) => {
    if (!isObject(node)) return;
    if (node.type !== "text" && !NODES.has(node.type as string)) return;
    const attrs = isObject(node.attrs) ? node.attrs : {};
    const block = typeof attrs.id === "string" ? attrs.id : around;
    for (const address of addressesOf(node)) {
      const own = parseInstanceAddress(address, instance);
      if (own?.kind === "board") {
        found.set(`${block} board ${own.id}`, { block, ...own });
      }
    }
    const { kind, target, board } = attrs;
    if (node.type === "board" && attributes.target!(board)) {
      const id = (board as string).toLowerCase();
      found.set(`${block} board ${id}`, { block, kind: "board", id });
    }
    if (
      (node.type === "reference" || node.type === "bookmark") &&
      (kind === "page" || kind === "task" || kind === "project") &&
      attributes.target!(target)
    ) {
      const id = (target as string).toLowerCase();
      found.set(`${block} ${kind} ${id}`, { block, kind, id });
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) visit(child, block);
    }
  };
  for (const node of content) visit(node, "");
  return [...found.values()];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BlockFile = { block: string; id: string };

/** The files that the blocks of a page show with image, file or a reference, per nearest block. */
export function listBlockFiles(content: unknown[]): BlockFile[] {
  const found = new Map<string, BlockFile>();
  const visit = (node: unknown, around: string) => {
    if (!isObject(node) || !NODES.has(node.type as string)) return;
    const attrs = isObject(node.attrs) ? node.attrs : {};
    const block = typeof attrs.id === "string" ? attrs.id : around;
    const name = fileAttribute(node);
    const file = name && attrs[name];
    if (typeof file === "string" && UUID.test(file)) {
      const id = file.toLowerCase();
      found.set(`${block} ${id}`, { block, id });
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) visit(child, block);
    }
  };
  for (const node of content) visit(node, "");
  return [...found.values()];
}

/** The bases that a page shows, each once. */
export const listShownBases = (content: unknown[]): string[] => [
  ...new Set(
    listTargets(content).flatMap(({ kind, id }) =>
      kind === "base" && UUID.test(id) ? [id.toLowerCase()] : [],
    ),
  ),
];

/** The id of the heading above a block, or of the block itself, for a link to that place. */
export function headingAbove(content: unknown[], block: string): string | null {
  let heading: string | null = null;
  const visit = (nodes: unknown[]): string | null | undefined => {
    for (const node of nodes) {
      if (!isObject(node)) continue;
      const attrs = isObject(node.attrs) ? node.attrs : {};
      if (node.type === "heading" && typeof attrs.id === "string") {
        heading = attrs.id;
      }
      if (attrs.id === block) return heading;
      if (Array.isArray(node.content)) {
        const found = visit(node.content);
        if (found !== undefined) return found;
      }
    }
  };
  return visit(content) ?? null;
}
