import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  inScopeSql,
  mayNameTaskSql,
  type ExportScope,
} from "@/lib/places/private";
import { instant, personSql } from "@/lib/tasks/sql";
import {
  ARCHIVED,
  CHANNEL_NAME,
  mayExist,
  participantSql,
  PLACE_TABLES,
  type ChatChannel,
  type ChatParticipant,
  type ChatPerson,
} from "./shared";

/**
 * What an export has of the chat, as far as the actor reads it at that moment: of the team its channels, and with the own
 * personal area the own conversations with people and agents. The export of a workspace never has one of these and does
 * not tell whether there are any. Nothing tells how far somebody has read. A token gets nothing of the chat, whatever its
 * level.
 */

export type ExportedChat = Pick<
  ChatChannel,
  "id" | "general" | "name" | "description" | "archived"
> & {
  kind: ChatChannel["kind"];
  /** Whose channel it is, null for every other kind. */
  place: { id: string; kind: "project" | "teamspace" } | null;
  /** With whom the direct conversation is, null for every other kind. */
  person: ChatPerson | null;
  /** The same of a conversation with an agent. */
  agent: ChatPerson | null;
};

// A new kind is left out until somebody decides about it. An empty conversation is only there for whoever has opened it.
const IN_EXPORT = {
  team: `c.kind IN ('open', 'private', 'place') AND (c.place_id IS NULL OR ${inScopeSql("team", "c.place_id")})`,
  own: `c.kind IN ('direct', 'agent') AND EXISTS (SELECT 1 FROM chat_message m WHERE m.channel_id = c.id AND m.position IS NOT NULL)`,
};

/** The channel of a place is called like it. */
const NAME = `COALESCE(cp.name, ct.name, ${CHANNEL_NAME})`;

/** All of them at once, a few bytes each. By name, the general channel first. */
export async function listChatsForExport(
  actor: Actor,
  workspaceId: string,
  scope: ExportScope = "team",
): Promise<ExportedChat[]> {
  if (!mayExist(actor, workspaceId)) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ExportedChat>(
      `SELECT c.id, c.kind, c.is_general AS general, ${NAME} AS name, c.description, ${ARCHIVED} AS archived,
              CASE WHEN c.place_id IS NOT NULL THEN json_build_object('id', c.place_id,
                'kind', CASE WHEN cp.id IS NULL THEN 'teamspace' ELSE 'project' END) END AS place,
              (SELECT ${personSql("d.other_id")} FROM chat_direct_member d
                WHERE d.channel_id = c.id AND d.user_id = app.acting_account()) AS person,
              (SELECT json_build_object('id', a.shown->'id', 'name', a.shown->'name')
                 FROM (SELECT app.agent_of_chat(c.id) AS shown WHERE c.kind = 'agent' OFFSET 0) a) AS agent
         FROM chat_channel c ${PLACE_TABLES}
        WHERE c.workspace_id = $1 AND c.id IN (SELECT app.readable_chat_channels()) AND ${IN_EXPORT[scope]}
        ORDER BY c.is_general DESC, lower(${NAME}), c.id`,
      [workspaceId],
    );
    return rows;
  });
}

/** A message or a reply. */
export type ExportedChatMessage = {
  id: string;
  /** Null once the account is gone. */
  author: ChatParticipant | null;
  /** Markdown, untrusted. Null once the message is deleted, and may be empty when it has files. */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** The emoji that came first at first, and with each everybody who has it. */
  reactions: { emoji: string; people: ChatParticipant[] }[];
  mentions: ChatPerson[];
  /** The task that was made from it, null also when the export must not name it. */
  taskId: string | null;
  files: ExportedChatFile[];
};
export type ExportedChatFile = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  scanStatus: string;
  /** Whether it lies in no place. Otherwise the files of its place have it. */
  inChat: boolean;
};

// The files of the chat are hidden from this query, those of a place are not. What else a message names stands in its text.
const MESSAGE = (
  scope: ExportScope,
) => `(SELECT row_to_json(j) FROM (SELECT m.id, ${participantSql("m.created_by", "m.agent_id", "m.channel_id")} AS author, m.body,
  ${instant("m.created_at")} AS "createdAt", ${instant("m.edited_at")} AS "editedAt", ${instant("m.deleted_at")} AS "deletedAt",
  (SELECT COALESCE(json_agg(json_build_object('emoji', e.emoji, 'people', e.people) ORDER BY e.first, e.emoji), '[]')
     FROM (SELECT r.emoji, min(r.created_at) AS first,
                  json_agg(${participantSql("r.user_id", "r.agent_id", "m.channel_id")} ORDER BY r.created_at, r.user_id, r.agent_id) AS people
             FROM chat_reaction r WHERE r.message_id = m.id GROUP BY r.emoji) e) AS reactions,
  (SELECT COALESCE(json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY lower(u.name), u.id), '[]')
     FROM chat_message_mention x JOIN auth_user u ON u.id = x.user_id WHERE x.message_id = m.id) AS mentions,
  (SELECT t.id FROM task t WHERE t.id = m.task_id AND t.deleted_at IS NULL AND ${mayNameTaskSql(scope, "t.id")}) AS "taskId",
  CASE WHEN EXISTS (SELECT 1 FROM chat_message_file mf WHERE mf.message_id = m.id) THEN
    (SELECT COALESCE(json_agg(json_build_object('id', f.id, 'name', f.name, 'contentType', f.content_type, 'size', f.size,
              'scanStatus', f.scan_state, 'inChat', NOT EXISTS (SELECT 1 FROM file pf WHERE pf.id = f.id))
              ORDER BY f.place), '[]')
       FROM app.chat_message_files(m.id) f) ELSE '[]' END AS files) j)`;

/** The messages of a channel in their order, deleted ones without their text. after: the position of the last one. */
export function listChatMessagesForExport(
  actor: Actor,
  channelId: string,
  { limit, after }: { limit: number; after: number | null },
  scope: ExportScope = "team",
): Promise<{
  items: { message: ExportedChatMessage; hasReplies: boolean }[];
  next: number | null;
}> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      message: ExportedChatMessage;
      hasReplies: boolean;
      position: number;
    }>(
      `SELECT ${MESSAGE(scope)} AS message, m.position::float8 AS position,
              EXISTS (SELECT 1 FROM chat_thread t WHERE t.id = m.id AND t.last_position > 0) AS "hasReplies"
         FROM chat_message m WHERE m.channel_id = $1 AND m.position > $2
        ORDER BY m.position LIMIT $3`,
      [channelId, after ?? 0, limit + 1],
    );
    return {
      items: rows.slice(0, limit),
      next: rows.length > limit ? rows[limit - 1]!.position : null,
    };
  });
}

/** Which of the messages the last reply of a page belongs to, counted from 1, and its position in the thread. */
export type ChatReplyCursor = { thread: number; position: number };

/** The replies to these messages, thread by thread and in their order. owner: the message. */
export async function listChatRepliesForExport(
  actor: Actor,
  messageIds: string[],
  { limit, after }: { limit: number; after: ChatReplyCursor | null },
  scope: ExportScope = "team",
): Promise<{
  items: { owner: string; entry: ExportedChatMessage }[];
  next: ChatReplyCursor | null;
}> {
  if (messageIds.length === 0) return { items: [], next: null };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<
      { owner: string; entry: ExportedChatMessage } & ChatReplyCursor
    >(
      // Of each thread no more than a page is looked at, however long it is.
      `SELECT p.owner, p.n::integer AS thread, p.position::float8 AS position, ${MESSAGE(scope)} AS entry
         FROM (SELECT o.id AS owner, o.n, r.id, r.position
                 FROM unnest($1::uuid[]) WITH ORDINALITY o (id, n)
                CROSS JOIN LATERAL (
                  SELECT x.id, x.thread_position AS position FROM chat_message x
                   WHERE x.thread_id = o.id AND x.thread_position > CASE WHEN o.n = $2 THEN $3::bigint ELSE 0 END
                   ORDER BY x.thread_position LIMIT $4) r
                WHERE o.n >= $2
                ORDER BY o.n, r.position LIMIT $4) p
         JOIN chat_message m ON m.id = p.id
        ORDER BY p.n, p.position`,
      [messageIds, after?.thread ?? 1, after?.position ?? 0, limit + 1],
    );
    const last = rows[limit - 1];
    return {
      items: rows.slice(0, limit),
      next:
        rows.length > limit && last
          ? { thread: last.thread, position: last.position }
          : null,
    };
  });
}
