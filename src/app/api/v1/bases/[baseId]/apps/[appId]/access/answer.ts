import { archived } from "@/app/api/v1/bases/answer";
import { errors } from "@/lib/api/errors";
import type {
  AppGrant,
  ChangeAppAccessResult,
  EndAppAccessResult,
  GiveAppAccessResult,
  PrepareAppGuestResult,
} from "@/lib/apps";

type Refusal = Exclude<
  | ChangeAppAccessResult
  | EndAppAccessResult
  | GiveAppAccessResult
  | PrepareAppGuestResult,
  { status: "changed" | "ended" | "granted" | "prepared" }
>;

/** Without whom it is for: the answer is stored for a while, and an address would outlive its account there. */
export const grantAnswer = ({ id, version, level, holder }: AppGrant) => ({
  id,
  version,
  level,
  kind: holder.kind,
});

export function throwAccessRefusal(result: Refusal): never {
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this base.");
    case "archived":
      throw archived();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "not_workspace_member":
      throw errors.invalidRequest(
        "The account is no member of the workspace.",
        "accountId",
      );
    case "unknown_group":
      throw errors.invalidRequest("There is no such group.", "groupId");
    case "takes_no_groups":
      throw errors.invalidRequest(
        "An app of a personal area takes single people only.",
        "groupId",
      );
    case "already_granted":
    case "already_member":
      throw errors.conflict(
        "There is access already.",
        undefined,
        "Change its level instead.",
      );
    case "invalid_email":
      throw errors.invalidRequest("Not an email address.", "email");
    case "unauthenticated":
      throw errors.unauthenticated();
    case "totp_required":
      throw errors.totpRequired();
    case "may_not_invite":
    case "invalid_role":
    case "role_not_assignable":
    case "owner_only":
      throw errors.forbidden(
        "The address is not in the workspace, and the account may not invite it.",
      );
    case "limited":
      throw errors.rateLimited(
        result.retryAfter,
        undefined,
        "Too many invitations from this workspace.",
      );
    case "account_exists":
      throw errors.conflict(
        "The account was just created.",
        "email",
        "Send the request again with a new Idempotency-Key.",
      );
    case "mail_failed":
      throw errors.unavailable(60, "The invitation could not be sent.");
  }
}
