import { errors } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import type {
  NewResponsibleGroupRefusal,
  ResponsibleGroupRefusal,
} from "@/lib/groups";
import type { TeamPlaceKind } from "@/lib/permissions";

/** What the routes of projects and teamspaces answer about the responsible group. */

/** The operations refuse a token as well, this tells why. */
export function refuseTokenForGroup(actor: Actor, group: unknown): void {
  if (group !== undefined && actor.tokenId !== undefined) {
    throw errors.tokenNotAllowed();
  }
}

export function throwResponsibleGroupRefusal(
  kind: TeamPlaceKind,
  status: ResponsibleGroupRefusal | NewResponsibleGroupRefusal | "last_manager",
  field: "responsibleGroup" | "responsibleGroupId",
): never {
  switch (status) {
    case "unknown_group":
      throw errors.invalidRequest(
        field === "responsibleGroup"
          ? "The account belongs to no such group in the workspace."
          : `There is no such group with a role in this ${kind}.`,
        field,
      );
    case "invalid_role":
      throw errors.invalidRequest(
        `There is no such role for a group in a ${kind}.`,
        field,
      );
    case "role_not_assignable":
      throw errors.forbidden(
        "The group would get rights that the account does not have here.",
      );
    case "last_manager":
      throw errors.conflict(
        `This would leave the ${kind} without anybody who may manage it.`,
        field,
        `Let another account manage the ${kind} first.`,
      );
  }
}
