import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { isConversationKind, type ChatNotifyLevel } from "./rules";
import {
  ARCHIVED,
  CHANNEL_COUNTS,
  CHANNEL_TABLES,
  mayExist,
  selectChannel,
  UNREAD_MESSAGES,
} from "./shared";
import { UNREAD_THREADS } from "./threads";

/**
 * SQL for the channels, conversations and threads of the actor, in all its workspaces, with something unread that
 * counts at the chat: their id, read_position and unread. The id is that of the channel or of the thread.
 */
export const UNREAD_CONVERSATIONS = `SELECT c.id, o.read_position, ${UNREAD_MESSAGES} AS unread
      FROM ${CHANNEL_TABLES}
     WHERE c.deleted_at IS NULL AND h.last_position > o.read_position AND NOT o.hidden AND NOT (${ARCHIVED})
       AND ${CHANNEL_COUNTS}
    UNION ALL
    ${UNREAD_THREADS}`;

export type SetChatNotifyResult =
  | { status: "set" }
  | {
      status:
        | "not_found"
        /** It may read the channel, but is not in it. */
        | "not_joined"
        /** Every message of a conversation concerns the actor, so there is nothing between all and muted. */
        | "no_mentions_only";
    };

/**
 * Chooses what of a channel the actor is told. Personal, and it ends with being in the channel. The other devices of
 * the actor hear of it like of reading.
 */
export function setChatNotify(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  level: ChatNotifyLevel,
): Promise<SetChatNotifyResult> {
  if (!mayExist(actor, workspaceId, channelId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<SetChatNotifyResult>(actor, async (client) => {
    const channel = await selectChannel(client, workspaceId, channelId);
    if (!channel) return { status: "not_found" };
    if (!channel.joined) return { status: "not_joined" };
    if (isConversationKind(channel.kind) && level === "mentions") {
      return { status: "no_mentions_only" };
    }
    await client.query("SELECT app.set_chat_notify_level($1, $2)", [
      channelId,
      level,
    ]);
    return { status: "set" };
  });
}
