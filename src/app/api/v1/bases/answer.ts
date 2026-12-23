import { ApiError, errors } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { placeMemberAnswer } from "@/app/api/v1/place-member-answer";
import { throwResponsibleGroupRefusal } from "@/app/api/v1/responsible-group";
import {
  getBase,
  type Base,
  type ChangeBaseResult,
  type ChangeBaseTableResult,
  type CreateBaseResult,
  type CreateBaseTableResult,
} from "@/lib/bases";

export function toAnswer({
  id,
  name,
  description,
  archived,
  responsibleGroup,
  version,
  roleName,
  tables,
}: Base) {
  return {
    id,
    name,
    description,
    archived,
    responsibleGroup,
    version,
    role: roleName,
    tables,
  };
}

const invalidName = () =>
  errors.invalidRequest(
    "The name is empty, too long or holds control characters.",
    "name",
  );
const invalidDescription = () =>
  errors.invalidRequest(
    "The description is too long or holds characters that cannot be stored.",
    "description",
  );

type Refusal =
  | Exclude<CreateBaseResult, { status: "created" }>
  | Exclude<ChangeBaseResult, { status: "changed" }>;

export function throwBaseRefusal(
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
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "unknown_group":
    case "invalid_role":
    case "role_not_assignable":
    case "last_manager":
      return throwResponsibleGroupRefusal("base", result.status, groupField);
  }
}

type TableRefusal =
  | Exclude<CreateBaseTableResult, { status: "created" }>
  | Exclude<ChangeBaseTableResult, { status: "changed" }>;

export function throwBaseTableRefusal(result: TableRefusal): never {
  switch (result.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not manage this base.");
    case "invalid_name":
      throw invalidName();
    case "invalid_description":
      throw invalidDescription();
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "archived":
      throw new ApiError({
        status: 409,
        code: "base_archived",
        message: "An archived base keeps its tables as they are.",
        next: "Bring the base back first: PATCH it with archived false.",
      });
    case "invalid_after":
      throw new ApiError({
        status: 400,
        code: "invalid_after",
        message: "Not another table of this base.",
        field: "after",
        next: "Name another table of this base, or null for the front.",
      });
  }
}

/** 204 for a change of the members, or the refusal. */
export function memberAnswer(
  actor: Actor,
  baseId: string,
  status: Parameters<typeof placeMemberAnswer>[2],
): Promise<Response> {
  return placeMemberAnswer("base", () => getBase(actor, baseId), status);
}
