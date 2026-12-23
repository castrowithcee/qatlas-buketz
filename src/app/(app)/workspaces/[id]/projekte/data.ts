import { cache } from "react";
import type { DisplayGroup, DisplayOptions } from "@/app/_ui/display-options";
import { loadGroups } from "@/app/_ui/load-groups";
import { ignoredNotes, type SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import {
  countProjectGroups,
  getProjectChoices,
  listProjectsPage,
  type OverviewProject,
  type ProjectFilter,
} from "@/lib/projects";
import { resolveProjectOptions } from "@/lib/views/content";
import type { ProjectView } from "@/lib/views/projects";
import {
  BY_STATUS,
  projectDisplay,
  projectGrouping,
  projectGroups,
  projectQuery,
  projectViewQuery,
  type ProjectSource,
} from "./view-options";

/** What the overview offers the actor; null when it is no member of the workspace. */
export const loadProjectSource = cache(
  async (actor: Actor, workspaceId: string): Promise<ProjectSource | null> => {
    const choices = await getProjectChoices(actor, workspaceId);
    const data = choices && (await getWorkspaceCatalogs(actor, workspaceId));
    return (
      data && {
        me: actor.accountId,
        statuses: data.catalogs["project-statuses"],
        ...choices,
      }
    );
  },
);

export const projectViewItems = (
  views: ProjectView[],
  path: string,
  source: ProjectSource,
): SavedViewItem[] =>
  views.map(
    ({ id, name, shared, canChange, version, presentation, ...view }) => {
      const { options, ignored } = resolveProjectOptions(view.options, source);
      const href =
        path + projectViewQuery({ ...options, presentation, view: id });
      const notes = ignoredNotes(ignored, projectDisplay(source).filters);
      return {
        id,
        name,
        shared,
        canChange,
        version,
        presentation,
        href,
        ignored: notes,
      };
    },
  );

/**
 * The display the address asks for: its presentation, else that of the open view. A view that the
 * actor does not see, or that is gone, is dropped, without telling which of the two it is.
 */
export function openProjectView(asked: DisplayOptions, items: SavedViewItem[]) {
  const open = items.find(({ id }) => id === asked.view);
  const byStatus = asked.view === BY_STATUS;
  return {
    options: {
      ...asked,
      view: open?.id ?? (byStatus ? BY_STATUS : undefined),
      presentation:
        asked.presentation ??
        open?.presentation ??
        (byStatus ? ("board" as const) : ("table" as const)),
    },
    unavailable: asked.view !== undefined && !open && !byStatus,
  };
}

export type ListedProjects = DisplayGroup<ProjectFilter> & {
  projects: OverviewProject[];
  more: boolean;
};

/**
 * The groups that are shown, each with its first projects. Every occurrence of a group key in
 * `more` adds one more page to that group. Empty groups are left out, except with `empty`.
 */
export async function loadProjectGroups(
  actor: Actor,
  workspaceId: string,
  source: ProjectSource,
  options: DisplayOptions,
  more: string[],
  { empty, members }: { empty: boolean; members: boolean },
): Promise<ListedProjects[] | null> {
  const { filter, sort, descending } = projectQuery(options, source);
  const counted = await countProjectGroups(actor, workspaceId, {
    filter,
    groupBy: projectGrouping(options, source),
  });
  if (counted.status !== "ok") return null;
  const groups = projectGroups(options, source, counted.groups).filter(
    ({ count }) => empty || count > 0,
  );
  return loadGroups(
    groups,
    more,
    { projects: [] as OverviewProject[], more: false },
    async (group, limit) => {
      const page = await listProjectsPage(actor, workspaceId, {
        filter: group.filter,
        sort,
        descending,
        limit,
        after: null,
        members,
      });
      return page.status === "ok"
        ? { projects: page.items, more: page.next !== null }
        : null;
    },
  );
}
