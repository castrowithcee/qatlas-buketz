import { errors } from "@/lib/api/errors";
import type {
  ChangeChatChannelResult,
  ChangeChatManagerResult,
  ChangeChatMessageResult,
  ChatBacklink,
  ChatChannel,
  ChatConversation,
  ChatMessage,
  ChatThread,
  CreateChatChannelResult,
  CreateChatTaskResult,
  DeleteChatChannelResult,
  DeleteChatMessageResult,
  EndChatMembershipResult,
  HideChatChannelResult,
  InviteToChatChannelResult,
  JoinChatChannelResult,
  OpenChatConversationResult,
  ReadChatChannelResult,
  ReadChatThreadResult,
  RestoreChatChannelResult,
  SwitchPlaceChatResult,
  SetChatNotifyResult,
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
  place,
  person,
  agent,
  guests,
  joined,
  canWrite,
  canManage,
  hidden,
  memberCount,
  lastPosition,
  readPosition,
  unread,
  notify,
  counts,
  version,
}: ChatChannel) => ({
  id,
  name,
  kind,
  general,
  description,
  archived,
  place,
  person,
  agent,
  guests,
  joined,
  canWrite,
  canManage,
  hidden,
  memberCount,
  lastPosition,
  readPosition,
  unread,
  notify,
  counts,
  version,
});

export const toConversationAnswer = (conversation: ChatConversation) => ({
  ...toAnswer(conversation),
  lastMessageAt: conversation.lastMessageAt,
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
  links,
  mentions,
  mentionedAgents,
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
  links,
  mentions,
  mentionedAgents,
});
export const toMessageAnswer = (message: ChatMessage) => ({
  ...toWriteAnswer(message),
  body: message.body,
});

/** A thread, or a message that names something, with its channel. */
export const toThreadAnswer = <T extends ChatThread | ChatBacklink>(
  thread: T,
) => ({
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
  | HideChatChannelResult
  | SetChatNotifyResult
  | SwitchPlaceChatResult
  | OpenChatConversationResult
  | ReadChatThreadResult
  | SetChatReactionResult
  | CreateChatTaskResult,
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
      | "read"
      | "hidden"
      | "set"
      | "switched"
      | "opened";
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
    case "read_only":
      throw errors.forbidden(
        "The account may only read here: it may not comment in the place of the channel, or can no longer write to the other person or agent.",
        "Ask somebody who manages the place for a role that may comment.",
      );
    case "of_place":
      throw errors.conflict(
        "This follows from the project or teamspace whose channel this is.",
        undefined,
        "Change the place or the roles in it, or switch its channel off.",
      );
    case "direct":
      throw errors.conflict(
        "A conversation is between its two people, or a person and an agent, and nothing about it can be changed.",
        undefined,
        "Hide it instead, or create a channel for more people.",
      );
    case "not_of_place":
      throw errors.conflict(
        "Only the channel of a project or teamspace and a conversation with one person or agent can be hidden.",
        undefined,
        "Leave the channel instead.",
      );
    case "no_mentions_only":
      throw errors.invalidRequest(
        "Of a conversation with one person or agent the account is told everything or nothing.",
        "notify",
      );
    case "personal_place":
      throw errors.conflict(
        "What lies in a personal area has no channel.",
        "enabled",
        "Hand the project over to the team first.",
      );
    case "archived_place":
      throw errors.conflict(
        "The place is archived.",
        "enabled",
        "Bring the place back first.",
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
    case "task_exists":
      throw errors.taskExists(result.taskId);
    case "project_not_found":
      throw errors.invalidRequest(
        "There is no such project in this workspace.",
        "projectId",
      );
    case "project_forbidden":
      throw errors.forbidden(
        "The account may not add tasks to this project.",
        "Choose another project or ask somebody who manages this one.",
      );
    case "invalid":
      throw errors.conflict(
        `The project takes no task without more values: ${result.message}`,
        "projectId",
        "Create the task in the project by hand.",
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
        "Ask somebody who manages the channel, or the place it belongs to, to bring it back.",
      );
    case "agent":
      throw errors.conflict(
        "An agent of the workspace manages no channel.",
        "manages",
        "Make a person a manager instead.",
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
