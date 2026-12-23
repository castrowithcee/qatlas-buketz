import { errors } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { throwResponsibleGroupRefusal } from "@/app/api/v1/responsible-group";
import {
  getTeamspace,
  type addTeamspaceMember,
  type changeTeamspaceMemberRole,
  type ChangeTeamspaceResult,
  type CreateTeamspaceResult,
  type Teamspace,
} from "@/lib/teamspaces";

export function toAnswer({
  id,
  name,
  description,
  archived,
  responsibleGroup,
  version,
  roleName,
}: Teamspace) {
  return {
    id,
    name,
    description,
    archived,
    responsibleGroup,
    version,
    role: roleName,
  };
}

type Refusal =
  | Exclude<CreateTeamspaceResult, { status: "created" }>
  | Exclude<ChangeTeamspaceResult, { status: "changed" }>;

export function throwTeamspaceRefusal(
  result: Refusal,
  forbidden: string,
  groupField: "responsibleGroup" | "responsibleGroupId",
): never {
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(forbidden);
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
    case "unknown_group":
    case "invalid_role":
    case "role_not_assignable":
    case "last_manager":
      return throwResponsibleGroupRefusal(
        "teamspace",
        result.status,
        groupField,
      );
  }
}

type MemberStatus = Awaited<
  ReturnType<typeof addTeamspaceMember | typeof changeTeamspaceMemberRole>
>["status"];

/** 204 for a change of the members, or the refusal. */
export async function memberAnswer(
  actor: Actor,
  teamspaceId: string,
  status: MemberStatus,
): Promise<Response> {
  switch (status) {
    case "added":
    case "changed":
    case "removed":
      return new Response(null, { status: 204 });
    case "forbidden":
      // The operation does not tell whether the teamspace exists for the account.
      throw (await getTeamspace(actor, teamspaceId))
        ? errors.forbidden("The account may not manage this teamspace.")
        : errors.notFound();
    case "invalid_role":
      throw errors.invalidRequest(
        "There is no such role for a member of a teamspace.",
        "roleId",
      );
    case "not_workspace_member":
      throw errors.invalidRequest(
        "The account is no member of the workspace.",
        "accountId",
      );
    case "already_member":
      throw errors.conflict(
        "The account is a member already.",
        "accountId",
        "Change its role instead.",
      );
    case "unknown_member":
      throw errors.notFound();
    case "last_manager":
      throw errors.conflict(
        "This is the last member who may manage the teamspace.",
        "accountId",
        "Let another member manage it first.",
      );
  }
}
