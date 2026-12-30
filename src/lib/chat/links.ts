import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { findAgentMentions, findMentions } from "@/lib/notifications/mentions";
import { MAX_MENTIONS } from "@/lib/notifications/rules";
import { mayHaveShortId } from "@/lib/pages/format/short-ids";
import { selectByShortId, toResolved } from "@/lib/tasks/short-id";
import { findNamed, mayName } from "./named";
import { CHAT_LINKS_MAX, type ChatLinkKind } from "./rules";

/**
 * What the text of a message names: objects of its workspace by their address, by a reference like
 * those of pages or by a short id, and people and agents by a mention. Whether a target exists or the writer
 * sees it is not told, only short ids need a task that the writer sees. See
 * V202612291636__chat_links.sql.
 */

/** Different ones that are looked up for one message. A short id is no rare thing, UTF-8 looks like one. */
const SHORT_IDS_MAX = 100;

type WrittenLink = {
  kind: ChatLinkKind;
  id: string;
  /** Nothing else in the text names it. */
  isShort: boolean;
};
export type ReadText = {
  links: WrittenLink[];
  mentions: string[];
  mentionedAgents: string[];
};

/** What a text names, for storeChatLinks. Each target once, and no more than count. */
export async function readChatText(
  client: PoolClient,
  workspaceId: string,
  body: string,
): Promise<ReadText> {
  // Parsing is only worth it where something can be.
  const named =
    mayName(body) || mayHaveShortId(body)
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
    mentionedAgents: findAgentMentions(body).slice(0, MAX_MENTIONS),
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
  { links, mentions, mentionedAgents }: ReadText,
): Promise<void> {
  await client.query(
    "SELECT app.set_chat_links($1, $2::text[], $3::uuid[], $4::boolean[], $5::uuid[], $6::uuid[])",
    [
      messageId,
      links.map(({ kind }) => kind),
      links.map(({ id }) => id),
      links.map(({ isShort }) => isShort),
      mentions,
      mentionedAgents,
    ],
  );
}
