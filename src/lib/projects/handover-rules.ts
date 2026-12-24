/** What handing over projects goes by. Without database access, so client components can use it too. */

/** Projects handed over in one transaction. */
export const HANDOVER_MAX_PROJECTS = 100;

/** Somebody named as a manager; undefined for whoever is no active member of the workspace. */
type NamedManager = { id: string; mayCreate: boolean } | undefined;

export type ManagerRefusal = {
  status:
    /** Nobody is named. */
    | "no_manager"
    /** One of them is no member of the workspace, or locked. */
    | "unknown_manager"
    /** The actor named themselves without the right to create projects of the team. */
    | "own_account_not_allowed"
    /** Neither the actor nor one of those named may create projects of the team. */
    | "creator_needed";
};

/** Why these cannot take the projects over, null when they can. */
export function checkManagers(
  managers: NamedManager[],
  actor: { id: string; mayCreate: boolean },
): ManagerRefusal | null {
  if (managers.length === 0) return { status: "no_manager" };
  if (managers.includes(undefined)) return { status: "unknown_manager" };
  if (actor.mayCreate) return null;
  if (managers.some((manager) => manager!.id === actor.id)) {
    return { status: "own_account_not_allowed" };
  }
  return managers.some((manager) => manager!.mayCreate)
    ? null
    : { status: "creator_needed" };
}
