import { cache } from "react";
import { fieldPeople, isPersonField, ME } from "@/app/_ui/display-options";
import { loadGroups } from "@/app/_ui/load-groups";
import { withFilterPeople, withNamedPeople } from "@/app/_ui/named-people";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProjectCatalogs } from "@/lib/catalogs/lists";
import {
  getProjectFields,
  type FieldValue,
  type ProjectFieldWithOptions,
} from "@/lib/fields";
import { checkPeople } from "@/lib/people";
import {
  countTaskGroups,
  getTaskView,
  getTypeLists,
  listOutsidePeople,
  listViewAgents,
  listSections,
  listTasksPage,
  type ListField,
  type Person,
  type Section,
  type SectionCursor,
  type SubtaskNode,
  type Task,
  type TaskField,
  type TaskGrouping,
} from "@/lib/tasks";
import {
  filterGroups,
  groupingOf,
  taskQuery,
  viewGroups,
  type ViewGroup,
  type ViewOptions,
  type ViewSource,
} from "./view-options";
import { agentEntry } from "./values";
import { quickAddOf, type QuickAddOptions } from "./values";

export type ListTask = Pick<
  Task,
  | "id"
  | "shortId"
  | "title"
  | "status"
  | "statusCategory"
  | "version"
  | "blocked"
  | "priority"
  | "labels"
  | "assignee"
  | "agent"
  | "deadline"
  | "claim"
  | "milestone"
  | "incomplete"
  | "parent"
  | "hiddenParent"
  | "subtasks"
  | "hiddenSubtasks"
  | "openSubtasks"
> & {
  placementVersion: number;
  /** The list of its types, read where a view offers to set one. */
  typeList?: string;
  /** Read on a page over several projects. */
  projects?: Task["projects"];
  /** The visible tasks below those of the list, where it folds them out. */
  below?: SubtaskNode[];
  /** Where the parent can be opened, for the board. */
  parentProjectId?: string | null;
};
export type ListGroup = ViewGroup & { tasks: ListTask[]; more: boolean };

export async function allSections(actor: Actor, projectId: string) {
  const sections: Section[] = [];
  let after: SectionCursor | null = null;
  do {
    const page = await listSections(actor, projectId, { limit: 100, after });
    if (!page) return null;
    sections.push(...page.items);
    after = page.next;
  } while (after);
  return sections;
}

/** Whom the fields of a new task in the project start with, as far as they can still be chosen. */
export const defaultPeople = (
  actor: Actor,
  projectId: string,
  fields: Pick<ProjectFieldWithOptions, "type" | "defaultValue">[],
) =>
  checkPeople(
    actor,
    { kind: "viewers", at: { placeIds: [projectId] } },
    fields.flatMap(({ type, defaultValue }) =>
      type === "person" && defaultValue ? [String(defaultValue)] : [],
    ),
  );

/**
 * What the project offers to the actor; null when it does not see the project. Of the people it only knows those that no
 * search finds: `withPeopleOf` adds whom filters choose by, and `loadTaskGroups` whom the tasks name.
 */
export const loadViewSource = cache(readViewSource);

async function readViewSource(
  actor: Actor,
  workspaceId: string,
  projectId: string,
): Promise<{
  source: ViewSource;
  /** Null when the actor may not add or change tasks. */
  quickAdd: QuickAddOptions | null;
  /** The sections with their versions, in their order. */
  sections: Section[];
} | null> {
  const view = await getTaskView(actor, projectId, null);
  const data = view && (await getWorkspaceCatalogs(actor, workspaceId));
  const own = data && (await getProjectCatalogs(actor, projectId));
  const sections = own && (await allSections(actor, projectId));
  const outside = sections && (await listOutsidePeople(actor, projectId));
  if (!view || !data || !own || !sections || !outside) return null;
  const fields = await getProjectFields(actor, projectId, "task");
  const agents = await listViewAgents(actor, projectId);
  const listed = {
    statuses: data.catalogs.statuses,
    types: data.catalogs["task-types"],
    lists: { status: own.statuses.listId, type: own.taskTypes.listId },
  };
  const source: ViewSource = {
    me: actor.accountId,
    ...listed,
    listsElsewhere: await readListsElsewhere(actor, projectId, listed),
    labels: data.catalogs.labels,
    sections: sections.map(({ id, name }) => ({ id, name })),
    people: outside,
    peopleScope: { kind: "viewers", at: { placeIds: [projectId] } },
    outside,
    agents: agents.map(agentEntry),
    fields: fields.map(
      ({ fieldId, name, description, type, archived, options }) => ({
        fieldId,
        name,
        description,
        type,
        archived,
        options,
      }),
    ),
  };
  const quickAdd = view.canEdit
    ? quickAddOf({
        task: null,
        statuses: source.statuses,
        types: source.types,
        lists: source.lists,
        labels: source.labels,
        people: await defaultPeople(actor, projectId, fields),
        peopleAt: { placeIds: [projectId] },
        agents: source.agents,
        fields,
      })
    : null;
  return { source, quickAdd, sections };
}

/** See ViewSource. Nothing is read as long as there are no other lists. */
async function readListsElsewhere(
  actor: Actor,
  projectId: string,
  { statuses, types, lists }: Pick<ViewSource, "statuses" | "types" | "lists">,
): Promise<string[]> {
  const found = new Set<string>();
  for (const [groupBy, entries] of [
    ["status", statuses],
    ["type", types],
  ] as const) {
    const others = entries.filter(({ listId }) => listId !== lists?.[groupBy]);
    if (others.length === 0) continue;
    const counted = await countTaskGroups(actor, projectId, {
      filter: {},
      groupBy,
    });
    if (counted.status !== "ok") continue;
    const met = new Set(counted.groups.map(({ value }) => value));
    for (const { id, listId } of others) {
      if (listId && met.has(id)) found.add(listId);
    }
  }
  return [...found];
}

/** The tasks of the groups with the lists of their types, all read at once. */
export async function withTypeLists(
  actor: Actor,
  groups: ListGroup[],
): Promise<ListGroup[]> {
  const lists = await getTypeLists(
    actor,
    groups.flatMap(({ tasks }) => tasks.map(({ id }) => id)),
  );
  return groups.map((group) => ({
    ...group,
    tasks: group.tasks.map((task) => ({ ...task, typeList: lists[task.id] })),
  }));
}

/** The source with those by whom the address or the saved views filter. It has to come before these are read. */
export const withPeopleOf = (
  actor: Actor,
  source: ViewSource,
  filters: Parameters<typeof withFilterPeople>[3],
) => withFilterPeople(actor, source, filterGroups(source), filters);

/** The source with those whom the tasks name. */
export const withTaskPeople = (
  actor: Actor,
  workspaceId: string,
  source: ViewSource,
  tasks: (Pick<ListTask, "assignee"> & {
    customFields?: Record<string, FieldValue>;
  })[],
) =>
  withNamedPeople(
    actor,
    workspaceId,
    source,
    tasks.flatMap(({ assignee, customFields }) => [
      assignee,
      ...fieldPeople(source.fields, customFields),
    ]),
  );

/** The source with those who are the groups, which need their names. */
export const withGroupPeople = (
  actor: Actor,
  workspaceId: string,
  source: ViewSource,
  { group }: ViewOptions,
  counts: { value: unknown }[],
) =>
  withNamedPeople(
    actor,
    workspaceId,
    source,
    group === "zustaendig" || isPersonField(source.fields, group)
      ? counts.map(({ value }) => value)
      : [],
  );

/** Whom a new task gets from the filters and the groups of a view, as far as a task of the project can name them. */
export async function presetPeople(
  actor: Actor,
  projectId: string,
  source: ViewSource,
  { filters, group }: ViewOptions,
  groups: Pick<ViewGroup, "value">[] = [],
): Promise<Person[]> {
  const ids = [
    ...filterGroups(source).flatMap(({ id, people }) =>
      people ? (filters[id] ?? []) : [],
    ),
    ...(group === "zustaendig" || isPersonField(source.fields, group)
      ? groups.map(({ value }) => String(value))
      : []),
  ].map((id) => (id === ME ? source.me : id));
  const at = { placeIds: [projectId] };
  const [seen, assignable] = await Promise.all([
    checkPeople(actor, { kind: "viewers", at }, ids),
    checkPeople(actor, { kind: "assignees", at }, ids),
  ]);
  return seen.map(({ id, name }) => ({
    id,
    name,
    assignable: assignable.some((one) => one.id === id),
  }));
}

/**
 * The groups that are shown, each with its first tasks. Every occurrence of a group key in `more`
 * adds one more page to that group. Empty groups are left out, except for sections or with `empty`. The source comes back
 * with everybody whom the groups and their tasks name.
 */
export async function loadTaskGroups(
  actor: Actor,
  workspaceId: string,
  projectId: string,
  source: ViewSource,
  options: ViewOptions,
  more: string[],
  empty = false,
  /** Further fields a view shows. */
  extra: readonly ListField[] = [],
): Promise<{ groups: ListGroup[]; source: ViewSource } | null> {
  const { filter, sort, descending } = taskQuery(options, source);
  const counted = await countTaskGroups(actor, projectId, {
    filter,
    // A project page offers neither of the groupings over several projects.
    groupBy: groupingOf(options, source) as TaskGrouping,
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
    ({ count, value }) =>
      empty || count > 0 || (options.group === "abschnitt" && value !== null),
  );

  const loaded = await loadGroups(
    groups,
    more,
    NO_TASKS,
    async (group, limit) => {
      const result = await listTasksPage(actor, projectId, {
        filter: group.filter,
        sort,
        descending,
        limit,
        after: null,
        fields: [...LIST_FIELDS, "placementVersion", ...extra],
      });
      return result.status === "ok"
        ? {
            tasks: result.items as ListTask[],
            more: result.next !== null,
          }
        : null;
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

export const LIST_FIELDS = [
  "id",
  "shortId",
  "title",
  "status",
  "statusCategory",
  "version",
  "blocked",
  "priority",
  "labels",
  "assignee",
  "agent",
  "deadline",
  "claim",
  "milestone",
  "incomplete",
  "parent",
  "hiddenParent",
  "subtasks",
  "hiddenSubtasks",
  "openSubtasks",
] as const satisfies readonly TaskField[];

/** What a group without tasks shows. */
export const NO_TASKS: Pick<ListGroup, "tasks" | "more"> = {
  tasks: [],
  more: false,
};
