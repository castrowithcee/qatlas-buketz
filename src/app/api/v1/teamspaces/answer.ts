import { errors } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { placeMemberAnswer } from "@/app/api/v1/place-member-answer";
import { throwResponsibleGroupRefusal } from "@/app/api/v1/responsible-group";
import {
  getTeamspace,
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

/** 204 for a change of the members, or the refusal. */
export function memberAnswer(
  actor: Actor,
  teamspaceId: string,
  status: Parameters<typeof placeMemberAnswer>[2],
): Promise<Response> {
  return placeMemberAnswer(
    "teamspace",
    () => getTeamspace(actor, teamspaceId),
    status,
  );
}
