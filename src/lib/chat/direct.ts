import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { instant, micros } from "@/lib/tasks/sql";
import {
  CHANNEL_COLUMNS,
  CHANNEL_COUNTS,
  CHANNEL_TABLES,
  mayExist,
  READ_COLUMNS,
  type ChatChannel,
  type ChatPerson,
} from "./shared";

/**
 * Direct conversations, a channel between two people of a workspace, and in the list those with agents as well, see
 * agents.ts. It exists for nobody but them, and
 * for the one who has not opened it only from the first message on. Messages, threads, reactions and
 * reading are those of every channel. Whom somebody can write to is up to app.direct_chat_people, which
 * the database asks each time: when it is no longer so, both only read. Nothing about the conversation
 * itself can be changed, and nobody deletes what the other one wrote.
 */

export type ChatConversation = ChatChannel & {
  /** When the last message was written, null while there is none, or none any more. */
  lastMessageAt: string | null;
};

/**
 * The conversations of the actor in the workspace $1 with the last message that is still there. Only its own rows are
 * visible.
 */
const LAST_MESSAGES = `(SELECT m.channel_id, m.hidden_through, m.other_id FROM chat_direct_member m
                WHERE m.workspace_id = $1 AND m.user_id = app.acting_account()
               UNION ALL
               SELECT m.channel_id, m.hidden_through, NULL FROM chat_with_agent m
                WHERE m.workspace_id = $1 AND m.user_id = app.acting_account()) d
       JOIN chat_head dh ON dh.channel_id = d.channel_id
      CROSS JOIN LATERAL (
        SELECT m.created_at FROM chat_message m WHERE m.channel_id = d.channel_id AND m.position <= dh.last_position
         ORDER BY m.position DESC LIMIT 1) dm`;

/** The time of the last message in microseconds and the id of the last conversation of a page. */
export type ChatConversationCursor = { key: string; id: string };
export type ChatConversationPage = {
  items: ChatConversation[];
  /** Where the next page starts; null on the last page. */
  next: ChatConversationCursor | null;
  /** In all of them that count, see ChatChannel, not only on this page. Hidden ones are left out. */
  unread: number;
};

/**
 * The conversations of the actor with people and agents, the one with the latest message first. Those without a message
 * and those that it has hidden are left out. Null without the workspace.
 */
export function listChatConversations(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: ChatConversationCursor | null },
): Promise<ChatConversationPage | null> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows: found } = await client.query<{
      allowed: boolean;
      unread: number;
    }>(
      `SELECT app.is_workspace_member($1) AS allowed,
              (SELECT COALESCE(sum(s.unread), 0)::float8
                 FROM (SELECT ${READ_COLUMNS} FROM ${CHANNEL_TABLES}
                        WHERE c.workspace_id = $1 AND c.kind IN ('direct', 'agent') AND NOT o.hidden AND ${CHANNEL_COUNTS}
                          AND h.last_position > o.read_position) s) AS unread`,
      [workspaceId],
    );
    if (!found[0]!.allowed) return null;
    const key = micros("dm.created_at");
    // The page is cut before anything is counted. One extra row tells whether another page follows.
    const { rows } = await client.query<{
      key: string;
      json: ChatConversation;
    }>(
      `SELECT p.key::text AS key,
              (SELECT row_to_json(e) FROM (SELECT ${CHANNEL_COLUMNS}, p.at AS "lastMessageAt") e) AS json
         FROM (SELECT d.channel_id, ${key} AS key, ${instant("dm.created_at")} AS at
                 FROM ${LAST_MESSAGES}
                WHERE (d.hidden_through IS NULL OR dh.last_position > d.hidden_through)
                  AND ($2::bigint IS NULL OR (${key}, d.channel_id) < ($2::bigint, $3::uuid))
                ORDER BY ${key} DESC, d.channel_id DESC LIMIT $4) p
         JOIN (${CHANNEL_TABLES}) ON c.id = p.channel_id
        ORDER BY p.key DESC, p.channel_id DESC`,
      [
        workspaceId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const last = rows[input.limit - 1];
    return {
      items: rows.slice(0, input.limit).map(({ json }) => json),
      next:
        rows.length > input.limit && last
          ? { key: last.key, id: last.json.id }
          : null,
      unread: found[0]!.unread,
    };
  });
}

export async function selectConversation(
  client: PoolClient,
  workspaceId: string,
  channelId: string,
): Promise<ChatConversation> {
  const { rows } = await client.query<ChatConversation>(
    `SELECT ${CHANNEL_COLUMNS},
            (SELECT ${instant("m.created_at")} FROM chat_message m
              WHERE m.channel_id = c.id AND m.position <= h.last_position
              ORDER BY m.position DESC LIMIT 1) AS "lastMessageAt"
       FROM ${CHANNEL_TABLES} WHERE c.workspace_id = $1 AND c.id = $2`,
    [workspaceId, channelId],
  );
  return rows[0]!;
}

export type OpenChatConversationResult =
  | { status: "opened"; conversation: ChatConversation }
  /** The actor can write to no such person or agent, for whatever reason. */
  | { status: "not_found" };

/**
 * The conversation of the actor with somebody, a new one when there is none. The other one learns of it
 * with the first message, and the actor does not learn whether it was there before. One that the actor
 * reads already is also found when nobody can write in it any more.
 */
export function openChatConversation(
  actor: Actor,
  workspaceId: string,
  personId: string,
): Promise<OpenChatConversationResult> {
  if (!mayExist(actor, workspaceId, personId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<OpenChatConversationResult>(
    actor,
    async (client) => {
      const { rows } = await client.query<{ id: string | null }>(
        "SELECT app.open_direct_chat($1, $2) AS id",
        [workspaceId, personId],
      );
      const id = rows[0]!.id;
      return id === null
        ? { status: "not_found" }
        : {
            status: "opened",
            conversation: await selectConversation(client, workspaceId, id),
          };
    },
  );
}

/**
 * With whom the actor has written last, the latest first, whoever wrote and also in hidden
 * conversations. Only those whom it can write to now.
 */
export function listRecentChatPeople(
  actor: Actor,
  workspaceId: string,
  limit: number,
): Promise<ChatPerson[]> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ChatPerson>(
      `SELECT u.id, u.name
         FROM (SELECT d.other_id, dm.created_at FROM ${LAST_MESSAGES}) l
         JOIN auth_user u ON u.id = l.other_id
        WHERE u.id IN (SELECT app.direct_chat_people($1, ARRAY(
                SELECT d.other_id FROM chat_direct_member d
                 WHERE d.workspace_id = $1 AND d.user_id = app.acting_account())))
        ORDER BY l.created_at DESC, u.id
        LIMIT $2`,
      [workspaceId, limit],
    );
    return rows;
  });
}
