import { cache } from "react";
import { loadGroups } from "@/app/_ui/load-groups";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProjectFields } from "@/lib/fields";
import {
  countTaskGroups,
  getTaskView,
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

/** What the project offers to the actor; null when it does not see the project. */
export const loadViewSource = cache(readViewSource);

async function readViewSource(
  actor: Actor,
  workspaceId: string,
  projectId: string,
): Promise<{
  source: ViewSource;
  /** Null when the actor may not add or change tasks. */
  quickAdd: QuickAddOptions | null;
  /** The people a task can name. Those of the source include former and other members. */
  members: Person[];
  /** The sections with their versions, in their order. */
  sections: Section[];
} | null> {
  const view = await getTaskView(actor, projectId, null);
  const data = view && (await getWorkspaceCatalogs(actor, workspaceId));
  const sections = data && (await allSections(actor, projectId));
  const outside = sections && (await listOutsidePeople(actor, projectId));
  if (!view || !data || !sections || !outside) return null;
  const fields = await getProjectFields(actor, projectId, "task");
  const agents = await listViewAgents(actor, projectId);
  const source: ViewSource = {
    me: actor.accountId,
    statuses: data.catalogs.statuses,
    types: data.catalogs["task-types"],
    labels: data.catalogs.labels,
    sections: sections.map(({ id, name }) => ({ id, name })),
    people: [...view.people.map(({ id, name }) => ({ id, name })), ...outside],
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
        labels: source.labels,
        people: view.people,
        agents: source.agents,
        fields,
      })
    : null;
  return { source, quickAdd, members: view.people, sections };
}

/**
 * The groups that are shown, each with its first tasks. Every occurrence of a group key in `more`
 * adds one more page to that group. Empty groups are left out, except for sections or with `empty`.
 */
export async function loadTaskGroups(
  actor: Actor,
  projectId: string,
  source: ViewSource,
  options: ViewOptions,
  more: string[],
  empty = false,
  /** Further fields a view shows. */
  extra: readonly ListField[] = [],
): Promise<ListGroup[] | null> {
  const { filter, sort, descending } = taskQuery(options, source);
  const counted = await countTaskGroups(actor, projectId, {
    filter,
    // A project page offers neither of the groupings over several projects.
    groupBy: groupingOf(options, source) as TaskGrouping,
  });
  if (counted.status !== "ok") return null;
  const groups = viewGroups(options, source, counted.groups).filter(
    ({ count, value }) =>
      empty || count > 0 || (options.group === "abschnitt" && value !== null),
  );

  return loadGroups(groups, more, NO_TASKS, async (group, limit) => {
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
  });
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
