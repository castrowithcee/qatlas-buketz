/** What a person can restrict a token to: the own workspaces, each with the own projects. */
export type ScopeOption = {
  id: string;
  name: string;
  projects: { id: string; name: string; archived: boolean }[];
};

/**
 * As stored at the token: workspaces reachable as a whole and single projects. Both null: not
 * restricted. The database functions in the token_beschraenkung migration read it the same way.
 */
export type StoredScope =
  | { workspaceIds: null; projectIds: null }
  | { workspaceIds: string[]; projectIds: string[] };

/**
 * Turns a selection into the stored form, null when it names anything that is not offered.
 * A selected project narrows its workspace to the selected projects, so a workspace selected
 * along with one of its projects is not kept as a whole.
 */
export function resolveScope(
  options: ScopeOption[],
  selection: { workspaceIds: string[]; projectIds: string[] },
): StoredScope | null {
  const workspaces = new Set(selection.workspaceIds);
  const projects = new Set(selection.projectIds);
  if (workspaces.size + projects.size === 0) {
    return { workspaceIds: null, projectIds: null };
  }
  const workspaceIds: string[] = [];
  const projectIds: string[] = [];
  for (const option of options) {
    const chosen = option.projects.filter((p) => projects.delete(p.id));
    projectIds.push(...chosen.map((p) => p.id));
    if (workspaces.delete(option.id) && chosen.length === 0) {
      workspaceIds.push(option.id);
    }
  }
  if (workspaces.size + projects.size > 0) return null;
  return { workspaceIds, projectIds };
}
