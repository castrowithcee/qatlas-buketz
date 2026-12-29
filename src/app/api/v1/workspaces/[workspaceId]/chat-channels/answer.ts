import { errors } from "@/lib/api/errors";
import type {
  ChangeChatChannelResult,
  ChangeChatManagerResult,
  ChangeChatMessageResult,
  ChatChannel,
  ChatMessage,
  CreateChatChannelResult,
  DeleteChatChannelResult,
  DeleteChatMessageResult,
  EndChatMembershipResult,
  InviteToChatChannelResult,
  JoinChatChannelResult,
  ReadChatChannelResult,
  RestoreChatChannelResult,
  WriteChatMessageResult,
} from "@/lib/chat";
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
  position,
  author,
  createdAt,
  editedAt,
  deletedAt,
  version,
}: ChatMessage) => ({
  id,
  position,
  author,
  createdAt,
  editedAt,
  deletedAt,
  version,
});
export const toMessageAnswer = (message: ChatMessage) => ({
  ...toWriteAnswer(message),
  body: message.body,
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
  | WriteChatMessageResult
  | ChangeChatMessageResult
  | DeleteChatMessageResult
  | ReadChatChannelResult,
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
