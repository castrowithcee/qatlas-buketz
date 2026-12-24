import { errors } from "@/lib/api/errors";
import { HANDOVER_MAX_PROJECTS, type HandoverRefusal } from "@/lib/projects";

export function throwHandoverRefusal(refusal: HandoverRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.tokenNotAllowed();
    case "wrong_number":
      throw errors.invalidRequest(
        `Send 1 to ${HANDOVER_MAX_PROJECTS} projects.`,
        "projects",
      );
    case "refused":
      throw errors.itemsRefused(
        refusal.projects.map(({ reason, ...project }) => ({
          ...project,
          code: reason,
        })),
      );
    case "no_manager":
      throw errors.invalidRequest("Send at least one manager.", "managerIds");
    case "unknown_manager":
      throw errors.invalidRequest(
        "One of the managers is no active member of the workspace.",
        "managerIds",
      );
    case "own_account_not_allowed":
      throw errors.conflict(
        "Nothing was changed. The account may not create projects of the team, so it cannot manage these.",
        "managerIds",
        "Name other managers.",
      );
    case "creator_needed":
      throw errors.conflict(
        "Nothing was changed. Neither the account nor one of the managers may create projects of the team.",
        "managerIds",
        "Name a manager who may create projects.",
      );
    case "unknown_group":
      throw errors.invalidRequest(
        "Not a group of the account.",
        "responsibleGroup",
      );
    case "invalid_role":
      throw errors.invalidRequest(
        "Not a role for a project of this workspace.",
        "responsibleGroup",
      );
    case "role_not_assignable":
      throw errors.forbidden("The role has rights that a manager has not.");
  }
}
