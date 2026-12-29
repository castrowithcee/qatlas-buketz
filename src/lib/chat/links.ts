import type { Nodes } from "mdast";
import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { parseChatAddress } from "@/lib/links/address";
import { findMentions } from "@/lib/notifications/mentions";
import { MAX_MENTIONS } from "@/lib/notifications/rules";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import {
  findShortIds,
  mayHaveShortId,
  type TextRun,
} from "@/lib/pages/format/short-ids";
import { selectByShortId, toResolved } from "@/lib/tasks/short-id";
import { CHAT_LINK_KINDS, CHAT_LINKS_MAX, type ChatLinkKind } from "./rules";
import { UUID } from "./shared";

/**
 * What the text of a message names: objects of its workspace by their address, by a reference like
 * those of pages or by a short id, and people by a mention. Whether a target exists or the writer
 * sees it is not told, only short ids need a task that the writer sees. See
 * V202612291402__chat_links.sql.
 */

/** Different ones that are looked up for one message. A short id is no rare thing, UTF-8 looks like one. */
const SHORT_IDS_MAX = 100;

type Named = { kind: ChatLinkKind; id: string } | { shortId: string };

const isChatLinkKind = (kind: string): kind is ChatLinkKind =>
  (CHAT_LINK_KINDS as readonly string[]).includes(kind);

/** They are part of a line, what stands in them continues a word. */
const IN_LINE = new Set(["emphasis", "strong", "delete", "textDirective"]);
/** Those that are a link, a name or code already. */
const TAKEN = new Set(["ref", "web", "mention", "code"]);
/** The end of the address of everything that has one, and the start of a reference. */
const MAY_NAME = /\/workspaces\/|\/api\/v1\/files\/|:(ref|web)/i;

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

  const own = `/workspaces/${workspaceId.toLowerCase()}/`;
  const address = (at: number, href: string) => {
    const target = parseChatAddress(href, instance);
    if (!target || !isChatLinkKind(target.kind)) return;
    const path = new URL(href, instance).pathname.toLowerCase();
    if (path.startsWith("/workspaces/") && !path.startsWith(own)) return;
    found.push({ at, named: { kind: target.kind, id: target.id } });
  };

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
      const attributes = node.attributes ?? {};
      if (node.name === "web") address(at, attributes.href ?? "");
      const [kind = "", id] = Object.entries(attributes)[0] ?? [];
      if (node.name === "ref" && isChatLinkKind(kind) && UUID.test(id ?? "")) {
        found.push({ at, named: { kind, id: id!.toLowerCase() } });
      }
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

type WrittenLink = {
  kind: ChatLinkKind;
  id: string;
  /** Nothing else in the text names it. */
  isShort: boolean;
};
type ReadText = { links: WrittenLink[]; mentions: string[] };

/** What a text names, for storeChatLinks. Each target once, and no more than count. */
export async function readChatText(
  client: PoolClient,
  workspaceId: string,
  body: string,
): Promise<ReadText> {
  // Parsing is only worth it where something can be.
  const named =
    MAY_NAME.test(body) || mayHaveShortId(body)
      ? findNamed(body, workspaceId, readAuthEnv().publicUrl)
      : [];
  const shortIds = [
    ...new Set(named.flatMap((it) => ("shortId" in it ? [it.shortId] : []))),
  ].slice(0, SHORT_IDS_MAX);
  const tasks =
    shortIds.length > 0
      ? await selectByShortId(client, shortIds, { workspaceId })
      : null;
  const links = new Map<string, WrittenLink>();
  for (const it of named) {
    const isShort = "shortId" in it;
    let kind: ChatLinkKind = "task";
    let id: string;
    if (isShort) {
      const resolved = toResolved(tasks!.get(it.shortId));
      if (resolved.status !== "found") continue;
      id = resolved.task.taskId;
    } else ({ kind, id } = it);
    const known = links.get(`${kind} ${id}`);
    if (known) known.isShort &&= isShort;
    else links.set(`${kind} ${id}`, { kind, id, isShort });
  }
  return {
    links: [...links.values()].slice(0, CHAT_LINKS_MAX),
    mentions: findMentions(body).slice(0, MAX_MENTIONS),
  };
}

/**
 * Keeps what the text of an own message names, instead of what it named before. Whom it mentions
 * counts only as far as they may read the channel, and takes part in the thread from then on. Part
 * of the transaction that writes the text, after it.
 */
export async function storeChatLinks(
  client: PoolClient,
  messageId: string,
  { links, mentions }: ReadText,
): Promise<void> {
  await client.query(
    "SELECT app.set_chat_links($1, $2::text[], $3::uuid[], $4::boolean[], $5::uuid[])",
    [
      messageId,
      links.map(({ kind }) => kind),
      links.map(({ id }) => id),
      links.map(({ isShort }) => isShort),
      mentions,
    ],
  );
}
