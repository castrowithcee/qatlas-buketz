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
 * null: not restricted. app.token_covers_place and its neighbours read it the same way.
 */
export type StoredScope =
  | { workspaceIds: null; placeIds: null }
  | { workspaceIds: string[]; placeIds: string[] };

/**
 * Turns a selection into the stored form, null when it names anything that is not offered.
 * A selected place narrows its workspace to the selected places, so a workspace selected along with
 * one of its projects, teamspaces, bases or personal areas is not kept as a whole.
 */
export function resolveScope(
  options: ScopeOption[],
  selection: {
    workspaceIds: string[];
    projectIds: string[];
    teamspaceIds: string[];
    baseIds: string[];
    personalIds?: string[];
  },
): StoredScope | null {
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
  if (unresolved() === 0) {
    return { workspaceIds: null, placeIds: null };
  }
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
  if (unresolved() > 0) return null;
  return { workspaceIds, placeIds };
}
