import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { micros } from "@/lib/tasks/sql";
import { CHAT_REACTIONS_MAX } from "./rules";
import {
  areIds,
  holdChannel,
  participantSql,
  selectChannel,
  selectMessage,
  type ChatMessage,
  type ChatParticipant,
  type Closed,
} from "./shared";

/**
 * Reactions to messages and replies: one for each person or agent and emoji. They take the same right as
 * writing and make nothing unread. A message brings the first names of each emoji along.
 */

// Exactly one emoji as Unicode recommends it for use, whatever it is made of. Not a literal, as the
// flag is newer than what the code is compiled for.
const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");
export const isChatEmoji = (text: string) => ONE_EMOJI.test(text);

export type SetChatReactionResult =
  /** Also when it was so already. */
  | { status: "changed"; message: ChatMessage }
  | {
      status:
        | "invalid_emoji"
        /** The message has CHAT_REACTIONS_MAX others. */
        | "too_many_emojis"
        | "already_deleted";
    }
  | Closed;

/** Sets the reaction of the actor to a message or takes it back. */
export async function setChatReaction(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  { emoji, reacted }: { emoji: string; reacted: boolean },
): Promise<SetChatReactionResult> {
  if (!areIds(workspaceId, channelId, messageId)) {
    return { status: "not_found" };
  }
  if (!isChatEmoji(emoji)) return { status: "invalid_emoji" };
  return withActingAccount<SetChatReactionResult>(actor, async (client) => {
    // From here on nobody else changes the reactions in the channel.
    const state = await holdChannel(client, workspaceId, channelId);
    const message =
      state === "not_found"
        ? null
        : await selectMessage(client, channelId, messageId);
    if (!message) return { status: "not_found" };
    if (state !== "open") return { status: state };
    const known = message.reactions.find((other) => other.emoji === emoji);
    if ((known?.reacted ?? false) === reacted) {
      return { status: "changed", message };
    }
    if (message.deletedAt !== null) return { status: "already_deleted" };
    if (!known && message.reactions.length >= CHAT_REACTIONS_MAX) {
      return { status: "too_many_emojis" };
    }
    await client.query("SELECT app.set_chat_reaction($1, $2, $3)", [
      messageId,
      emoji,
      reacted,
    ]);
    return {
      status: "changed",
      message: (await selectMessage(client, channelId, messageId))!,
    };
  });
}

export type ChatReaction = ChatParticipant & { emoji: string };
/** The time of the last reaction of a page in microseconds, with what tells it from others. */
export type ChatReactionCursor = {
  key: string;
  id: string;
  emoji: string;
  /** Empty for a person. */
  agent: string;
};

/**
 * Everybody who reacted to a message, or only those with one emoji, the first one first. Null when
 * the message does not exist for the actor.
 */
export function listChatReactions(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  input: {
    emoji?: string;
    limit: number;
    after: ChatReactionCursor | null;
  },
): Promise<{ items: ChatReaction[]; next: ChatReactionCursor | null } | null> {
  if (!areIds(workspaceId, channelId, messageId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (
      !(await selectChannel(client, workspaceId, channelId)) ||
      !(await selectMessage(client, channelId, messageId))
    ) {
      return null;
    }
    const key = micros("r.created_at");
    const agent = "COALESCE(r.agent_id::text, '')";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{
      key: string;
      emoji: string;
      person: ChatParticipant;
    }>(
      `SELECT ${key}::text AS key, r.emoji, ${participantSql("r.user_id", "r.agent_id", "r.channel_id")} AS person
         FROM chat_reaction r
        WHERE r.message_id = $1 AND ($2::text IS NULL OR r.emoji = $2::text)
          AND ($3::bigint IS NULL OR (${key}, r.user_id, r.emoji, ${agent}) > ($3::bigint, $4::uuid, $5::text, $6::text))
        ORDER BY ${key}, r.user_id, r.emoji, ${agent}
        LIMIT $7`,
      [
        messageId,
        input.emoji ?? null,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.after?.emoji ?? null,
        input.after?.agent ?? null,
        input.limit + 1,
      ],
    );
    const items = rows
      .slice(0, input.limit)
      .map(({ emoji, person }) => ({ ...person, emoji }));
    const last = items.at(-1);
    return {
      items,
      next:
        rows.length > input.limit && last
          ? {
              key: rows[input.limit - 1]!.key,
              id: last.id,
              emoji: last.emoji,
              agent: last.agent?.id ?? "",
            }
          : null,
    };
  });
}
