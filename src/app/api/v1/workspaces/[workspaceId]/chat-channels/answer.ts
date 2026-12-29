import { errors } from "@/lib/api/errors";
import type {
  ChangeChatChannelResult,
  ChangeChatManagerResult,
  ChangeChatMessageResult,
  ChatChannel,
  ChatMessage,
  ChatThread,
  CreateChatChannelResult,
  DeleteChatChannelResult,
  DeleteChatMessageResult,
  EndChatMembershipResult,
  InviteToChatChannelResult,
  JoinChatChannelResult,
  ReadChatChannelResult,
  ReadChatThreadResult,
  RestoreChatChannelResult,
  SetChatReactionResult,
  WriteChatReplyResult,
} from "@/lib/chat";
import { CHAT_REACTIONS_MAX } from "@/lib/chat/rules";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";

export const toAnswer = ({
  id,
  name,
  kind,
  general,
  description,
  archived,
  joined,
  canManage,
  memberCount,
  lastPosition,
  readPosition,
  unread,
  version,
}: ChatChannel) => ({
  id,
  name,
  kind,
  general,
  description,
  archived,
  joined,
  canManage,
  memberCount,
  lastPosition,
  readPosition,
  unread,
  version,
});

/**
 * The answer to a write, without the text: it is kept under the Idempotency-Key for a day, and a
 * deleted text must be gone at once. The number in the sequence never goes out: it would tell how
 * often something was changed.
 */
export const toWriteAnswer = ({
  id,
  threadId,
  position,
  author,
  createdAt,
  editedAt,
  deletedAt,
  version,
  revision,
  thread,
  reactions,
}: ChatMessage) => ({
  id,
  threadId,
  position,
  author,
  createdAt,
  editedAt,
  deletedAt,
  version,
  revision,
  thread,
  reactions,
});
export const toMessageAnswer = (message: ChatMessage) => ({
  ...toWriteAnswer(message),
  body: message.body,
});

export const toThreadAnswer = (thread: ChatThread) => ({
  ...thread,
  message: toMessageAnswer(thread.message),
});

type Refusal = Exclude<
  | CreateChatChannelResult
  | ChangeChatChannelResult
  | DeleteChatChannelResult
  | RestoreChatChannelResult
  | JoinChatChannelResult
  | EndChatMembershipResult
  | InviteToChatChannelResult
  | ChangeChatManagerResult
  | WriteChatReplyResult
  | ChangeChatMessageResult
  | DeleteChatMessageResult
  | ReadChatChannelResult
  | ReadChatThreadResult
  | SetChatReactionResult,
  {
    status:
      | "created"
      | "changed"
      | "deleted"
      | "restored"
      | "joined"
      | "ended"
      | "invited"
      | "existing"
      | "read";
  }
>;

/** Thrown, so that the transaction with its Idempotency-Key entry rolls back. */
export function throwChatRefusal(result: Refusal): never {
  switch (result.status) {
    case "not_found":
    case "unknown_member":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(
        "The account may not do this in the chat.",
        "Ask somebody who manages the channel.",
      );
    case "invalid_name":
      throw errors.invalidRequest(
        "The name is empty, too long or holds control characters.",
        "name",
      );
    case "invalid_description":
      throw errors.invalidRequest(
        "The description is too long or holds characters that cannot be stored.",
        "description",
      );
    case "invalid_body":
      throw errors.invalidRequest(
        `The message is empty, longer than ${COMMENT_MAX_LENGTH} characters or holds characters that cannot be stored.`,
        "body",
      );
    case "not_joined":
      throw errors.forbidden(
        "The account is not in the channel.",
        "Join the channel first.",
      );
    case "id_taken":
      throw errors.conflict(
        "The id is taken.",
        "id",
        "Send the message with a new random id.",
      );
    case "is_reply":
      throw errors.conflict(
        "The message is a reply itself.",
        undefined,
        "Reply to the message of the channel that its threadId names.",
      );
    case "invalid_emoji":
      throw errors.invalidRequest(
        "This is not exactly one emoji as Unicode recommends it.",
        "emoji",
      );
    case "too_many_emojis":
      throw errors.conflict(
        `The message has reactions with ${CHAT_REACTIONS_MAX} different emojis already.`,
        "emoji",
        "Take one of those.",
      );
    case "already_deleted":
      throw errors.conflict(
        "The message is deleted.",
        undefined,
        "Write a new message instead.",
      );
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "not_workspace_member":
      throw errors.invalidRequest(
        "The account is no member of the workspace.",
        "accountId",
      );
    case "general":
      throw errors.conflict(
        "Everybody in the workspace but its guests is in this channel, always.",
        undefined,
        "Nothing to do.",
      );
    case "archived":
      throw errors.conflict(
        "The channel is archived.",
        undefined,
        "Ask somebody who manages the channel to bring it back.",
      );
    case "already_member":
      throw errors.conflict(
        "The account is in the channel already.",
        undefined,
        "Nothing to do.",
      );
    case "last_manager":
      throw errors.conflict(
        "Nobody else would manage the channel.",
        "manages",
        "Make another member a manager first.",
      );
  }
}
