import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { seesObject } from "@/lib/links/read";
import { micros } from "@/lib/tasks/sql";
import { areIds, PLACE_TABLES, type ChatMessage } from "./shared";
import { CHANNEL_JSON, MESSAGE_JSON, type ChatThread } from "./threads";

/** A message or reply that names something, with its channel. */
export type ChatBacklink = {
  /** That of the message. */
  id: string;
  channel: ChatThread["channel"];
  message: ChatMessage;
};
/** When the last message of a page was written, in microseconds, and its id. */
export type ChatBacklinkCursor = { key: string; id: string };

/**
 * The messages that name a task or page, or that the task was made from, the last one first. Only
 * from channels that the actor may read, and nothing tells whether there are others. Null when it
 * does not see the object, and for a token without a level for the chat.
 */
export function listChatBacklinks(
  actor: Actor,
  kind: "task" | "page",
  id: string,
  input: { limit: number; after: ChatBacklinkCursor | null },
): Promise<{ items: ChatBacklink[]; next: ChatBacklinkCursor | null } | null> {
  if (!areIds(id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const chat = await client.query<{ some: boolean }>(
      "SELECT app.acting_chat_level() <> 'none' AS some",
    );
    if (!chat.rows[0]!.some || !(await seesObject(client, kind, id))) {
      return null;
    }
    const key = micros("m.created_at");
    // One extra row tells whether another page follows. The policies leave out what the actor may not
    // read, and an address can name the object from another workspace.
    const { rows } = await client.query<{ key: string; item: ChatBacklink }>(
      `SELECT p.key::text AS key,
              json_build_object('id', p.id, 'channel', p.channel, 'message', ${MESSAGE_JSON("p.id")}) AS item
         FROM (SELECT m.id, ${key} AS key, ${CHANNEL_JSON} AS channel
                 FROM chat_message m JOIN chat_channel c ON c.id = m.channel_id ${PLACE_TABLES}
                WHERE m.id IN (SELECT l.message_id FROM chat_message_link l WHERE l.target_id = $1 AND l.kind = '${kind}'
                               UNION ALL
                               SELECT x.id FROM chat_message x WHERE x.task_id = $1)
                  AND c.workspace_id = (SELECT o.workspace_id FROM ${kind} o WHERE o.id = $1)
                  AND ($2::bigint IS NULL OR (${key}, m.id) < ($2::bigint, $3::uuid))
                ORDER BY ${key} DESC, m.id DESC LIMIT $4) p
        ORDER BY p.key DESC, p.id DESC`,
      [id, input.after?.key ?? null, input.after?.id ?? null, input.limit + 1],
    );
    const last = rows[input.limit - 1];
    return {
      items: rows.slice(0, input.limit).map(({ item }) => item),
      next:
        rows.length > input.limit && last
          ? { key: last.key, id: last.item.id }
          : null,
    };
  });
}
