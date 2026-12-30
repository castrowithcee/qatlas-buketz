import type { Actor } from "@/lib/auth/actor";
import { UNREAD_CONVERSATIONS } from "@/lib/chat/notify";
import { withActingAccount } from "@/lib/db";
import { MAX_UNREAD_COUNT } from "./rules";

/**
 * The number on the symbol of the app: the unread notifications in the list and everything unread that counts at the
 * chat, in all workspaces of the actor. A mention that is unread there as well counts once.
 */
export function countBadge(actor: Actor): Promise<number> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ count: number }>(
      `WITH conversation AS MATERIALIZED (${UNREAD_CONVERSATIONS})
       SELECT ((SELECT COALESCE(sum(c.unread), 0) FROM conversation c)
               + (SELECT count(*)
                    FROM (SELECT 1 FROM notification n
                           WHERE n.account_id = $1 AND n.in_app AND n.read_at IS NULL
                             AND NOT EXISTS (
                               SELECT 1 FROM conversation c
                                WHERE c.id = COALESCE(n.chat_thread_id, n.chat_channel_id)
                                  AND c.read_position < n.chat_position)
                           LIMIT $2) x))::float8 AS count`,
      [actor.accountId, MAX_UNREAD_COUNT],
    );
    return rows[0]!.count;
  });
}
