import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { micros } from "@/lib/tasks/sql";
import {
  areIds,
  ARCHIVED,
  CHANNEL_NAME,
  eventCounts,
  mayExist,
  MESSAGE_COLUMNS,
  PLACE_TABLES,
  selectChannel,
  type ChatChannel,
  type ChatMessage,
} from "./shared";

/**
 * Threads as the actor has read them. It takes part in one (chat_thread_member) once it has written the message that it
 * hangs on or a reply, or was mentioned in one of them, and in every one of its conversations. That counts only as long as
 * it is in the channel, and what is unread there says nothing about the channel itself. The replies are in messages.ts.
 */

/** How far the actor has read in a thread, all of one moment. */
export type ChatThreadReadState = {
  /** Null, like unread, when it takes no part, and for a token. */
  readPosition: number | null;
  /** Of the last reply, 0 when there is none. */
  lastPosition: number;
  /** Replies of others after it that are not deleted. */
  unread: number | null;
  /** Whether they belong in the number at the chat, unless the channel is archived. False when it takes no part, and for a token. */
  counts: boolean;
};

export type ChatThread = ChatThreadReadState & {
  /** That of the message. */
  id: string;
  channel: {
    id: string;
    name: string;
    kind: ChatChannel["kind"];
    archived: boolean;
  };
  /** The one it hangs on. */
  message: ChatMessage;
};

/** The threads t that the actor takes part in as p, being in their channel as o. */
const OWN_THREADS = `chat_thread_member p
       JOIN own_chat_channel o ON o.channel_id = p.channel_id AND o.user_id = p.user_id
       JOIN chat_thread t ON t.id = p.thread_id`;
const IS_OWN =
  "p.user_id = app.acting_account() AND (SELECT app.acting_token()) IS NULL";
// From the numbers of the thread, like that of a channel.
const UNREAD = `(t.last_position - p.read_position
         - (SELECT count(*) FROM chat_message x
             WHERE x.thread_id = t.id AND x.thread_position > p.read_position AND x.deleted_at IS NOT NULL)
         - (SELECT count(*) FROM chat_message x
             WHERE x.thread_id = t.id AND x.thread_position > p.read_position AND x.deleted_at IS NULL
               AND x.created_by = p.user_id AND x.agent_id IS NULL))::float8`;
const STATE_COLUMNS = `p.read_position::float8 AS "readPosition", t.last_position::float8 AS "lastPosition",
       ${UNREAD} AS unread`;
/** With the channel c and the own membership o in it. In a conversation every reply is a direct message. */
const COUNTS = `(o.notify_level <> 'muted'
       AND CASE WHEN c.kind IN ('direct', 'agent') THEN ${eventCounts("chat_direct")} ELSE ${eventCounts("chat_reply")} END)`;
/** That of the channel c, with its PLACE_TABLES. */
export const CHANNEL_JSON = `json_build_object('id', c.id, 'name', ${CHANNEL_NAME}, 'kind', c.kind, 'archived', ${ARCHIVED})`;
export const MESSAGE_JSON = (id: string) =>
  `(SELECT row_to_json(j) FROM (SELECT ${MESSAGE_COLUMNS} FROM chat_message m WHERE m.id = ${id}) j)`;

/** The threads of the actor in all its workspaces with something unread that counts, see UNREAD_CONVERSATIONS. */
export const UNREAD_THREADS = `SELECT t.id, p.read_position AS read_position, ${UNREAD} AS unread
      FROM ${OWN_THREADS} JOIN chat_channel c ON c.id = p.channel_id AND c.deleted_at IS NULL ${PLACE_TABLES}
     WHERE ${IS_OWN} AND NOT (${ARCHIVED}) AND ${COUNTS} AND t.last_position > p.read_position`;

/** The time of the last reply in microseconds and the id of the last thread of a page. */
export type ChatThreadCursor = { key: string; id: string };
export type ChatThreadPage = {
  items: ChatThread[];
  next: ChatThreadCursor | null;
  /** In all threads of the actor that count, those in archived channels left out. */
  unread: number;
};

/**
 * The threads that the actor takes part in, the one with the latest reply first. Those without a
 * reply that is not deleted are left out. Null without the workspace.
 */
export function listChatThreads(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: ChatThreadCursor | null },
): Promise<ChatThreadPage | null> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const key = micros("t.last_reply_at");
    // One extra row tells whether another page follows. The page is cut before anything is counted.
    const { rows } = await client.query<{
      allowed: boolean;
      unread: number;
      threads: { key: string; thread: ChatThread }[];
    }>(
      `SELECT app.is_workspace_member($1) AS allowed,
              (SELECT COALESCE(sum(${UNREAD}), 0)::float8
                 FROM ${OWN_THREADS} JOIN chat_channel c ON c.id = p.channel_id ${PLACE_TABLES}
                WHERE ${IS_OWN} AND c.workspace_id = $1 AND NOT (${ARCHIVED}) AND ${COUNTS}
                  AND t.last_position > p.read_position) AS unread,
              (SELECT COALESCE(json_agg(json_build_object('key', s.key::text, 'thread', s.thread)
                                        ORDER BY s.key DESC, s.id DESC), '[]')
                 FROM (SELECT t.key, t.id,
                              (SELECT row_to_json(e) FROM (
                                 SELECT t.id, t.channel, ${MESSAGE_JSON("t.id")} AS message, ${STATE_COLUMNS}, t.counts
                                   FROM (SELECT t.user_id, t.read_position) p) e) AS thread
                         FROM (SELECT ${key} AS key, t.id, t.last_position, p.user_id, p.read_position,
                                      ${CHANNEL_JSON} AS channel, ${COUNTS} AS counts
                                 FROM ${OWN_THREADS} JOIN chat_channel c ON c.id = p.channel_id ${PLACE_TABLES}
                                WHERE ${IS_OWN} AND c.workspace_id = $1 AND t.replies > 0
                                  AND ($2::bigint IS NULL OR (${key}, t.id) < ($2::bigint, $3::uuid))
                                ORDER BY ${key} DESC, t.id DESC LIMIT $4) t) s) AS threads`,
      [
        workspaceId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const { allowed, unread, threads } = rows[0]!;
    if (!allowed) return null;
    const last = threads[input.limit - 1];
    return {
      items: threads.slice(0, input.limit).map(({ thread }) => thread),
      next:
        threads.length > input.limit && last
          ? { key: last.key, id: last.thread.id }
          : null,
      unread,
    };
  });
}

async function selectThread(
  client: PoolClient,
  workspaceId: string,
  channelId: string,
  threadId: string,
): Promise<ChatThread | null> {
  const { rows } = await client.query<ChatThread>(
    `SELECT f.id, ${CHANNEL_JSON} AS channel, ${MESSAGE_JSON("f.id")} AS message, s."readPosition",
            COALESCE((SELECT t.last_position FROM chat_thread t WHERE t.id = f.id), 0)::float8 AS "lastPosition",
            s.unread, COALESCE(s.counts, false) AS counts
       FROM chat_message f
       JOIN chat_channel c ON c.id = f.channel_id
       ${PLACE_TABLES}
       LEFT JOIN LATERAL (SELECT ${STATE_COLUMNS}, ${COUNTS} AS counts FROM ${OWN_THREADS} WHERE ${IS_OWN} AND p.thread_id = f.id) s ON true
      WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL AND f.id = $3 AND f.thread_id IS NULL`,
    [workspaceId, channelId, threadId],
  );
  return rows[0] ?? null;
}

/**
 * The thread of a message of a channel, also before there is a reply. Null when the message does
 * not exist for the actor or is a reply itself.
 */
export function getChatThread(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  threadId: string,
): Promise<ChatThread | null> {
  if (!areIds(workspaceId, channelId, threadId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectThread(client, workspaceId, channelId, threadId),
  );
}

export type ReadChatThreadResult =
  | { status: "read"; thread: ChatThread }
  | { status: "not_found" | "not_joined" };

/**
 * Marks every reply up to a position as read, at most up to the end. What was read stays read, and
 * for whoever takes no part nothing happens. Only the actor learns of it.
 */
export function readChatThread(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  threadId: string,
  position: number,
): Promise<ReadChatThreadResult> {
  if (!mayExist(actor, workspaceId, channelId, threadId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<ReadChatThreadResult>(actor, async (client) => {
    const channel = await selectChannel(client, workspaceId, channelId);
    const before =
      channel && (await selectThread(client, workspaceId, channelId, threadId));
    if (!before) return { status: "not_found" };
    if (!channel.joined) return { status: "not_joined" };
    await client.query("SELECT app.read_chat_thread($1, $2)", [
      threadId,
      position,
    ]);
    // Gone when somebody has just taken the actor out of a private channel.
    const thread = await selectThread(client, workspaceId, channelId, threadId);
    return thread ? { status: "read", thread } : { status: "not_found" };
  });
}

export type OwnChatThreadState = {
  channelId: string;
  threadId: string;
  readPosition: number;
  lastPosition: number;
  unread: number;
  counts: boolean;
};

/** Of these threads, those that the actor takes part in. */
export function listChatThreadStates(
  actor: Actor,
  workspaceId: string,
  threadIds: string[],
): Promise<OwnChatThreadState[]> {
  if (!mayExist(actor, workspaceId, ...threadIds)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<OwnChatThreadState>(
      `SELECT p.channel_id AS "channelId", t.id AS "threadId", ${STATE_COLUMNS}, ${COUNTS} AS counts
         FROM ${OWN_THREADS} JOIN chat_channel c ON c.id = p.channel_id
        WHERE ${IS_OWN} AND c.workspace_id = $1 AND t.id = ANY ($2)`,
      [workspaceId, threadIds],
    );
    return rows;
  });
}

/** Where the actor has marked something as read within the last seconds, for streams. */
export function listChatThreadsRead(
  actor: Actor,
  workspaceId: string,
  seconds: number,
): Promise<{ threadId: string; readPosition: number }[]> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      threadId: string;
      readPosition: number;
    }>(
      `SELECT p.thread_id AS "threadId", p.read_position::float8 AS "readPosition"
         FROM chat_thread_member p JOIN chat_channel c ON c.id = p.channel_id
        WHERE ${IS_OWN} AND c.workspace_id = $1 AND p.read_at > now() - make_interval(secs => $2)`,
      [workspaceId, seconds],
    );
    return rows;
  });
}
