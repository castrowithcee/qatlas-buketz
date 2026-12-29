import type { Nodes } from "mdast";
import type { TextDirective } from "mdast-util-directive";
import { parseChatAddress } from "@/lib/links/address";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import { findShortIds, type TextRun } from "@/lib/pages/format/short-ids";
import { CHAT_LINK_KINDS, type ChatLinkKind } from "./rules";

/** What the text of a message names. Without access to anything, so that the browser can use it too. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type NamedObject = { kind: ChatLinkKind; id: string };
type Named = NamedObject | { shortId: string };

const isChatLinkKind = (kind: string): kind is ChatLinkKind =>
  (CHAT_LINK_KINDS as readonly string[]).includes(kind);

/** They are part of a line, what stands in them continues a word. */
const IN_LINE = new Set(["emphasis", "strong", "delete", "textDirective"]);
/** Those that are a link, a name or code already. */
const TAKEN = new Set(["ref", "web", "mention", "code"]);
/** The end of the address of everything that has one, and the start of a reference. */
const MAY_NAME = /\/workspaces\/|\/api\/v1\/files\/|:(ref|web)/i;

/** Whether it is worth to read the text for addresses and references. */
export const mayName = (text: string) => MAY_NAME.test(text);

/** What an address leads to, null for what has no card or lies in another workspace. */
export function namedByAddress(
  href: string,
  workspaceId: string,
  instance: URL,
): NamedObject | null {
  const target = parseChatAddress(href, instance);
  if (!target || !isChatLinkKind(target.kind)) return null;
  const path = new URL(href, instance).pathname.toLowerCase();
  const own = `/workspaces/${workspaceId.toLowerCase()}/`;
  if (path.startsWith("/workspaces/") && !path.startsWith(own)) return null;
  return { kind: target.kind, id: target.id };
}

/** What a reference like :ref[]{task="<id>"} leads to, null for what has no card. */
export function namedByReference({
  attributes,
}: TextDirective): NamedObject | null {
  const [kind = "", id] = Object.entries(attributes ?? {})[0] ?? [];
  return isChatLinkKind(kind) && UUID.test(id ?? "")
    ? { kind, id: id!.toLowerCase() }
    : null;
}

/** In the order of the text. What stands in code is none, nor is what lies in another workspace by its address. */
export function findNamed(
  body: string,
  workspaceId: string,
  instance: URL,
): Named[] {
  const found: { at: number; named: Named }[] = [];
  const definitions = new Map<string, string>();
  const references: { at: number; identifier: string }[] = [];
  const runs: TextRun[] = [];
  /** Where each run starts in the text. */
  const starts: number[] = [];

  const add = (at: number, named: NamedObject | null) => {
    if (named) found.push({ at, named });
  };
  const address = (at: number, href: string) =>
    add(at, namedByAddress(href, workspaceId, instance));

  let tree: Nodes;
  try {
    // As the parser takes it.
    tree = parseMarkdown(body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    return [];
  }
  // A stack instead of recursion, because marks may be nested thousands of times.
  const waiting: { node: Nodes; isPlain: boolean }[] = [
    { node: tree, isPlain: true },
  ];
  while (waiting.length > 0) {
    const { node, isPlain } = waiting.pop()!;
    const at = node.position!.start.offset!;
    if (node.type === "text" || node.type === "inlineCode") {
      runs.push({ text: node.value, isPlain: isPlain && node.type === "text" });
      starts.push(at);
      continue;
    }
    const isLink = node.type === "link" || node.type === "linkReference";
    if (!isLink && !IN_LINE.has(node.type)) {
      runs.push({ text: "\n", isPlain: false });
      starts.push(at);
    }
    if (node.type === "link") address(at, node.url);
    if (node.type === "linkReference") {
      references.push({ at, identifier: node.identifier });
    }
    // The first definition of a label counts.
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    if (node.type === "textDirective") {
      if (node.name === "web") address(at, node.attributes?.href ?? "");
      if (node.name === "ref") add(at, namedByReference(node));
    }
    if (!("children" in node)) continue;
    const isFree =
      !isLink && !(node.type === "textDirective" && TAKEN.has(node.name));
    for (const child of node.children.toReversed()) {
      waiting.push({ node: child, isPlain: isPlain && isFree });
    }
  }
  for (const { at, identifier } of references) {
    const href = definitions.get(identifier);
    if (href !== undefined) address(at, href);
  }
  for (const { id, run, from } of findShortIds(runs)) {
    found.push({ at: starts[run]! + from, named: { shortId: id } });
  }
  return found.sort((a, b) => a.at - b.at).map(({ named }) => named);
}
