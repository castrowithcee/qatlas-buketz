import { errors } from "@/lib/api/errors";
import type { HandoverRefusal } from "@/lib/places/handover";
import { HANDOVER_MAX_PLACES } from "@/lib/places/handover-rules";

/** what: how the request names what it hands over. */
export function throwHandoverRefusal(
  refusal: HandoverRefusal,
  what: "projects" | "bases",
): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.tokenNotAllowed();
    case "wrong_number":
      throw errors.invalidRequest(
        `Send 1 to ${HANDOVER_MAX_PLACES} ${what}.`,
        what,
      );
    case "refused":
      throw errors.itemsRefused(
        refusal.items.map(({ reason, ...item }) => ({ ...item, code: reason })),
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
        `Nothing was changed. The account may not create ${what} of the team, so it cannot manage these.`,
        "managerIds",
        "Name other managers.",
      );
    case "creator_needed":
      throw errors.conflict(
        `Nothing was changed. Neither the account nor one of the managers may create ${what} of the team.`,
        "managerIds",
        `Name a manager who may create ${what}.`,
      );
    case "unknown_group":
      throw errors.invalidRequest(
        "Not a group of the account.",
        "responsibleGroup",
      );
    case "invalid_role":
      throw errors.invalidRequest(
        "Not a role for a place of this workspace.",
        "responsibleGroup",
      );
    case "role_not_assignable":
      throw errors.forbidden("The role has rights that a manager has not.");
  }
}
