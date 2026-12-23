import { errors } from "@/lib/api/errors";
import type {
  AddGroupMemberResult,
  ChangeGroupLeadResult,
  ChangeGroupResult,
  CreateGroupResult,
  DeleteGroupResult,
  Group,
  RemoveGroupMemberResult,
} from "@/lib/groups";

export function toAnswer({
  id,
  name,
  description,
  memberCount,
  version,
}: Group) {
  return { id, name, description, memberCount, version };
}

type Refusal = Exclude<
  | CreateGroupResult
  | ChangeGroupResult
  | DeleteGroupResult
  | ChangeGroupLeadResult
  | AddGroupMemberResult
  | RemoveGroupMemberResult,
  { status: "created" | "changed" | "deleted" | "added" | "removed" }
>;

/** Thrown, so that the transaction with its Idempotency-Key entry rolls back. */
export function throwGroupRefusal(result: Refusal): never {
  switch (result.status) {
    case "not_found":
    case "unknown_member":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage these groups.");
    case "totp_required":
      throw errors.totpRequired();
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
    case "group_not_assignable":
      throw errors.groupNotAssignable();
    case "not_workspace_member":
      throw errors.invalidRequest(
        "The account is no member of the workspace.",
        "accountId",
      );
    case "already_member":
      throw errors.conflict(
        "The account is a member of the group already.",
        "accountId",
        "Nothing to do.",
      );
    case "last_manager":
      throw errors.conflict(
        "This would leave a place without anybody who may manage it.",
        undefined,
        "Let another account manage that place first.",
      );
  }
}
