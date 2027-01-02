import { cache } from "react";
import { MORE_PARAM } from "@/app/_ui/display-options";
import { loadGroups } from "@/app/_ui/load-groups";
import { ignoredNotes, type SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import { myTasksPath } from "@/lib/auth/routes";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { listEntryLists } from "@/lib/catalogs/lists";
import {
  countWorkspaceTaskGroups,
  getMyTaskSetup,
  listMoveProjects,
  listWorkspaceTasksPage,
  type MyTaskProject,
  type TaskField,
} from "@/lib/tasks";
import { resolveOptions } from "@/lib/views";
import type { MyView } from "@/lib/views/my-tasks";
import {
  LIST_FIELDS,
  NO_TASKS,
  withGroupPeople,
  withTaskPeople,
  withTypeLists,
  type ListGroup,
  type ListTask,
} from "../projekte/[projectId]/aufgaben/list-data";
import {
  projectIdOf,
  type TaskPlace,
} from "../projekte/[projectId]/aufgaben/place";
import { agentEntry } from "../projekte/[projectId]/aufgaben/values";
import { CALENDAR_PARAMS } from "../projekte/[projectId]/kalender/address";
import {
  filterGroups,
  groupingOf,
  readView,
  savedViewHref,
  taskQuery,
  viewGroups,
  type ViewOptions,
  type ViewSource,
} from "../projekte/[projectId]/aufgaben/view-options";

/** How a choice of projects tells the ones in personal areas from those of the team. */
export const projectLabel = ({
  name,
  personalAreaId,
}: {
  name: string;
  personalAreaId: string | null;
}) => (personalAreaId ? `${name} (persönlich)` : name);

/** What "Meine Aufgaben" offers the actor; null when it is no member of the workspace. */
export const loadMyTasks = cache(async (actor: Actor, workspaceId: string) => {
  const setup = await getMyTaskSetup(actor, workspaceId);
  const data = setup && (await getWorkspaceCatalogs(actor, workspaceId));
  if (!setup || !data) return null;
  const [first, ...others] = data.catalogs.statuses;
  // Only the filter names the lists, and only when there are several.
  const lists =
    others.some(({ listId }) => listId !== first?.listId) &&
    (await listEntryLists(actor, workspaceId, "statuses", {
      limit: 1000,
      after: null,
    }));
  const source: ViewSource = {
    me: actor.accountId,
    acrossProjects: true,
    statuses: data.catalogs.statuses,
    statusLists: lists ? lists.items : undefined,
    types: data.catalogs["task-types"],
    labels: data.catalogs.labels,
    sections: [],
    people: [],
    peopleScope: { kind: "my_tasks_filter", workspaceId },
    agents: setup.agents.map(agentEntry),
    projects: setup.projects.map((project) => ({
      id: project.id,
      name: projectLabel(project),
      color: project.color,
    })),
    fields: setup.fields,
  };
  const place: TaskPlace = {
    workspaceId,
    path: myTasksPath(workspaceId),
    projectId: null,
    projects: Object.fromEntries(
      setup.projects.map(({ id, canEdit, fieldIds }) => [
        id,
        { canEdit, members: [], fieldIds },
      ]),
    ),
    moveProjects: (await listMoveProjects(actor, workspaceId)).map((target) => {
      const own = setup.projects.find(({ id }) => id === target.id);
      return own ? { ...target, name: projectLabel(own) } : target;
    }),
  };
  return { source, place, projects: setup.projects };
});

export const myViewItems = (
  views: MyView[],
  path: string,
  source: ViewSource,
) =>
  views.map(({ id, name, version, presentation, options: stored }) => {
    const { options, ignored } = resolveOptions(stored, source);
    const item: SavedViewItem = {
      id,
      name,
      version,
      presentation,
      shared: false,
      canChange: true,
      href: savedViewHref(path, { ...options, presentation, view: id }),
      ignored: ignoredNotes(ignored, filterGroups(source)),
    };
    return { item, options };
  });

/**
 * The display the address asks for. Without an open view, or with an unknown one, the first one is
 * open; it also says what an address without display options shows.
 */
export function openDisplay(
  query: URLSearchParams,
  views: ReturnType<typeof myViewItems>,
  source: ViewSource,
): ViewOptions {
  const asked = readView(query, source);
  const found = views.find(({ item }) => item.id === asked.view);
  const { item, options } = found ?? views[0]!;
  const unknown = asked.view !== undefined && !found;
  const bare = [...query.keys()].every((key) =>
    ["ansicht", "darstellung", MORE_PARAM, ...CALENDAR_PARAMS].includes(key),
  );
  return {
    ...(unknown || bare ? options : asked),
    view: item.id,
    presentation: (!unknown && asked.presentation) || item.presentation,
  };
}

/** A task is opened in the first of its projects: one the actor may edit in, if there is one. */
export function orderProjects<T extends { id: string }>(
  projects: T[],
  known: MyTaskProject[],
): T[] {
  const rank = (id: string) => {
    const project = known.find((one) => one.id === id);
    return project ? (project.canEdit ? 0 : 1) : null;
  };
  return projects
    .filter(({ id }) => rank(id) !== null)
    .sort((a, b) => rank(a.id)! - rank(b.id)!);
}

/** The tasks with the projects they can be opened in. One that left all shown projects is gone. */
export const placeOwnTasks = (tasks: ListTask[], projects: MyTaskProject[]) =>
  tasks.flatMap((task) => {
    const own = orderProjects(task.projects!, projects);
    return own.length > 0
      ? [{ ...task, projects: own, placementVersion: 0 }]
      : [];
  });

/** Like loadTaskGroups for the own tasks of the workspace. */
export async function loadMyTaskGroups(
  actor: Actor,
  {
    source,
    place,
    projects,
  }: NonNullable<Awaited<ReturnType<typeof loadMyTasks>>>,
  options: ViewOptions,
  more: string[],
  empty = false,
  extra: readonly TaskField[] = [],
): Promise<{ groups: ListGroup[]; source: ViewSource } | null> {
  const { workspaceId } = place;
  const { filter, sort, descending } = taskQuery(options, source);
  const counted = await countWorkspaceTaskGroups(actor, workspaceId, {
    filter,
    groupBy: groupingOf(options, source),
  });
  if (counted.status !== "ok") return null;
  const named = await withGroupPeople(
    actor,
    workspaceId,
    source,
    options,
    counted.groups,
  );
  const groups = viewGroups(options, named, counted.groups).filter(
    ({ count }) => empty || count > 0,
  );
  const loaded = await loadGroups(
    groups,
    more,
    NO_TASKS,
    async (group, limit) => {
      const result = await listWorkspaceTasksPage(actor, workspaceId, {
        filter: group.filter,
        sort,
        descending,
        limit,
        after: null,
        fields: [...LIST_FIELDS, "projects", ...extra],
      });
      if (result.status !== "ok") return null;
      return {
        tasks: placeOwnTasks(result.items as ListTask[], projects),
        more: result.next !== null,
      };
    },
  );
  return (
    loaded && {
      groups: extra.includes("type")
        ? await withTypeLists(actor, loaded)
        : loaded,
      source: await withTaskPeople(
        actor,
        workspaceId,
        named,
        loaded.flatMap(({ tasks }) => tasks),
      ),
    }
  );
}

/** The place for a view of these groups: only their projects. */
export function placeOf(
  place: TaskPlace,
  groups: { tasks: ListTask[] }[],
): TaskPlace {
  const shown = new Set(
    groups.flatMap(({ tasks }) =>
      tasks.map((task) => projectIdOf(place, task)),
    ),
  );
  return {
    ...place,
    projects: Object.fromEntries(
      [...shown].map((id) => [id, place.projects[id]!]),
    ),
  };
}

/** Whether any task of the workspace is assigned to the actor, whatever its status. */
export async function hasTasks(actor: Actor, workspaceId: string) {
  const counted = await countWorkspaceTaskGroups(actor, workspaceId, {
    filter: { assignee: ["me"] },
    groupBy: "priority",
  });
  return counted.status === "ok" && counted.groups.length > 0;
}
