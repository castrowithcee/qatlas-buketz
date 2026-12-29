/** What a person can restrict a token to: the own workspaces, each with the own places. */
export type ScopeOption = {
  id: string;
  name: string;
  projects: {
    id: string;
    name: string;
    archived: boolean;
    /** Whether it lies in a personal area. */
    personal: boolean;
  }[];
  teamspaces: { id: string; name: string; archived: boolean }[];
  /** personal: as for the projects. */
  bases: { id: string; name: string; archived: boolean; personal: boolean }[];
  /**
   * The own personal area, if there is one yet, and those the account is invited to. Each stands for
   * its pages and files alone, its projects and bases are chosen one by one.
   */
  personal: { id: string; name: string }[];
};

/**
 * As stored at the token: workspaces reachable as a whole and single places, of whatever kind. Both
 * null: not restricted. app.acting_token_covers and its neighbours read it the same way.
 */
export type StoredScope =
  | { workspaceIds: null; placeIds: null }
  | { workspaceIds: string[]; placeIds: string[] };

export type ScopeRefusal =
  /** Names something that is not offered. */
  | "invalid_scope"
  /** Names nothing: a token without a restriction has to be asked for. */
  | "empty_scope"
  /** Asks for all workspaces and for single ones or places at once. */
  | "mixed_scope";

/**
 * Turns a selection into the stored form.
 * A selected place narrows its workspace to the selected places, so a workspace selected along with
 * one of its projects, teamspaces, bases or personal areas is not kept as a whole.
 * What a token names already (held) may stay although it is not offered: the account no longer reaches it, and its kind
 * may be unknown.
 */
export function resolveScope(
  options: ScopeOption[],
  selection: {
    allWorkspaces?: boolean;
    workspaceIds: string[];
    projectIds: string[];
    teamspaceIds: string[];
    baseIds: string[];
    personalIds?: string[];
  },
  held: { workspaceIds: string[]; placeIds: string[] } = {
    workspaceIds: [],
    placeIds: [],
  },
): StoredScope | ScopeRefusal {
  const workspaces = new Set(selection.workspaceIds);
  const projects = new Set(selection.projectIds);
  const teamspaces = new Set(selection.teamspaceIds);
  const bases = new Set(selection.baseIds);
  const personal = new Set(selection.personalIds);
  const unresolved = () =>
    workspaces.size +
    projects.size +
    teamspaces.size +
    bases.size +
    personal.size;
  if (selection.allWorkspaces) {
    if (unresolved() > 0) return "mixed_scope";
    return { workspaceIds: null, placeIds: null };
  }
  if (unresolved() === 0) return "empty_scope";
  const workspaceIds: string[] = [];
  const placeIds: string[] = [];
  for (const option of options) {
    const chosen = [
      ...option.projects.filter((p) => projects.delete(p.id)),
      ...option.teamspaces.filter((t) => teamspaces.delete(t.id)),
      ...option.bases.filter((b) => bases.delete(b.id)),
      ...option.personal.filter((p) => personal.delete(p.id)),
    ];
    placeIds.push(...chosen.map((place) => place.id));
    if (workspaces.delete(option.id) && chosen.length === 0) {
      workspaceIds.push(option.id);
    }
  }
  for (const id of held.workspaceIds) {
    if (workspaces.delete(id)) workspaceIds.push(id);
  }
  for (const id of held.placeIds) {
    let isLeft = false;
    for (const places of [projects, teamspaces, bases, personal]) {
      isLeft = places.delete(id) || isLeft;
    }
    if (isLeft && !placeIds.includes(id)) placeIds.push(id);
  }
  if (unresolved() > 0) return "invalid_scope";
  return { workspaceIds, placeIds };
}
