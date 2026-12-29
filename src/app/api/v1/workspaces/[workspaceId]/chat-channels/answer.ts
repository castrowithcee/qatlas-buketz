import { errors } from "@/lib/api/errors";
import type {
  ChangeChatChannelResult,
  ChangeChatManagerResult,
  ChatChannel,
  CreateChatChannelResult,
  DeleteChatChannelResult,
  EndChatMembershipResult,
  InviteToChatChannelResult,
  JoinChatChannelResult,
  RestoreChatChannelResult,
} from "@/lib/chat";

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
  version,
});

type Refusal = Exclude<
  | CreateChatChannelResult
  | ChangeChatChannelResult
  | DeleteChatChannelResult
  | RestoreChatChannelResult
  | JoinChatChannelResult
  | EndChatMembershipResult
  | InviteToChatChannelResult
  | ChangeChatManagerResult,
  {
    status:
      | "created"
      | "changed"
      | "deleted"
      | "restored"
      | "joined"
      | "ended"
      | "invited";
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
