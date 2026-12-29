import { cache } from "react";
import {
  fieldPeople,
  isPersonField,
  NO_VALUE,
  type DisplayGroup,
  type DisplayOptions,
} from "@/app/_ui/display-options";
import { withFilterPeople, withNamedPeople } from "@/app/_ui/named-people";
import { ignoredNotes, type SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import {
  getProjectChoices,
  listProjectGroups,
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
        people: [],
        peopleScope: { kind: "project_filter", workspaceId },
        ...choices,
      }
    );
  },
);

/** The source with those by whom the address or the saved views filter. It has to come before these are read. */
export const withPeopleOf = (
  actor: Actor,
  source: ProjectSource,
  filters: Parameters<typeof withFilterPeople>[3],
) => withFilterPeople(actor, source, projectDisplay(source).filters, filters);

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

const PROJECTS_PER_PAGE = 50;
/** Above 10 groups each shows fewer projects at first, so that all together stay about this many. */
const FIRST_ROWS = 500;

/**
 * The groups that are shown, each with its first projects. Every occurrence of a group key in
 * `more` adds one more page to that group. Empty groups are left out, except with `empty`. The source comes back with
 * everybody who is a group or a value of a shown project.
 */
export async function loadProjectGroups(
  actor: Actor,
  workspaceId: string,
  source: ProjectSource,
  options: DisplayOptions,
  more: string[],
  {
    empty,
    members,
    datedFirst = false,
  }: { empty: boolean; members: boolean; datedFirst?: boolean },
): Promise<{ groups: ListedProjects[]; source: ProjectSource } | null> {
  const { filter, sort, descending } = projectQuery(options, source);
  const extra: Record<string, number> = {};
  for (const key of more) {
    // From the address, and jsonb takes no arbitrary text.
    if (!/^[\w-]{1,60}$/.test(key)) continue;
    // The keys of the groups without a value and of the one without grouping.
    const value = key === NO_VALUE || key === "alle" ? "null" : key;
    extra[value] = (extra[value] ?? 0) + PROJECTS_PER_PAGE;
  }
  const listed = await listProjectGroups(actor, workspaceId, {
    filter,
    sort,
    descending,
    groupBy:
      options.group === "keine" ? null : projectGrouping(options, source),
    perGroup: PROJECTS_PER_PAGE,
    rows: FIRST_ROWS,
    more: extra,
    members,
    datedFirst,
  });
  if (listed.status !== "ok") return null;
  const named = await withNamedPeople(actor, workspaceId, source, [
    ...(options.group === "leitung" ||
    isPersonField(source.fields, options.group)
      ? listed.groups.map(({ value }) => value)
      : []),
    ...listed.groups.flatMap(({ items }) =>
      items.flatMap(({ customFields }) =>
        fieldPeople(source.fields, customFields),
      ),
    ),
  ]);
  const groups = projectGroups(options, named, listed.groups)
    .filter(({ count }) => empty || count > 0)
    .map((group) => {
      const found = listed.groups.find(({ value }) => value === group.value);
      const projects = found?.items ?? [];
      return { ...group, projects, more: projects.length < group.count };
    });
  return { groups, source: named };
}
