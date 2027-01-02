import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { areActive, type StatusCategory } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { recordLinkChanges, setTaskReferences } from "@/lib/links/store";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import {
  TEXT_KEY_LENGTH,
  checkFieldValues,
  fieldSort,
  fieldValuesSql,
  writeFieldValues,
  type FieldSort,
  type FieldValues,
  type Parameter,
} from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import { AGENT_SQL, resolveAgent, type TaskAgent } from "./agent";
import { ATTACHMENT_SQL, type TaskAttachment } from "./attachments";
import { CLAIM_SQL, type Claim } from "./claim";
import { DEPENDENCY_SQL, type TaskDependencies } from "./dependencies";
import { requestMissingPreviews, textLinkAddresses } from "@/lib/link-previews";
import { CURRENT_DESCRIPTION_SQL, followSoon } from "./description-sql";
import {
  INVALID_DESCRIPTION,
  joinDescription,
  prepareTaskChange,
  writeDescription,
  type ChangeOptions,
  type DescriptionRefusal,
  type PreparedTaskChange,
} from "./description-write";
import { saveDescription, saveSoon } from "./description-version";
import { filteredTasksSql, seesTimes, type TaskFilter } from "./filter";
import { HIERARCHY_SQL, type TaskHierarchy } from "./hierarchy";
import { historyOf, recordHistory } from "./history";
import {
  firstOpenStatusSql,
  holdLists,
  refuseEntry,
  type ListOwner,
} from "./lists";
import { PROJECT_SQL, type TaskProjects } from "./projects";
import { recordNamedTasks, recordTask } from "./record";
import {
  REQUIREMENT_SQL,
  describeMissing,
  refuseDone,
  type IncompleteTask,
  type TaskRequirements,
} from "./requirements";
import {
  TITLE_MAX_LENGTH,
  isDescription,
  normalizeTaskDate,
  normalizeTitle,
  type Priority,
  type TaskDate,
  type TaskOrder,
  type TaskSort,
} from "./rules";
import { shortIdSql } from "./short-id";
import { DEADLINE_END_SQL, instant, micros, utcDate, utcDayKey } from "./sql";

export * from "./attachments";
export * from "./calendar";
export {
  ACTING_AGENT_SQL,
  agentLabel,
  type OfferedAgent,
  type TaskAgent,
} from "./agent";
export * from "./claim";
export * from "./comments";
export * from "./counts";
export * from "./dependencies";
export * from "./export";
export { followTaskDescription } from "./description-follow";
export * from "./description-live";
export { IS_BEING_WRITTEN_SQL, TASK_DESCRIPTION_JOB } from "./description-sql";
export {
  DESCRIPTION_CLEANUP_JOB,
  deleteCoveredDescriptions,
} from "./description-cleanup";
export {
  TASK_VERSION_JOB,
  saveRestingDescription,
} from "./description-version";
export {
  prepareTaskChange,
  type ChangeOptions,
  type DescriptionBase,
  type PreparedTaskChange,
  type RevisedChange,
} from "./description-write";
export type { TaskFilter, WorkspaceTaskFilter } from "./filter";
export * from "./hierarchy";
export * from "./mine";
export { listHistory, recordHistory, type HistoryEntry } from "./history";
export * from "./history-names";
export {
  getInProjectLists,
  getTaskLists,
  getTypeLists,
  selectAllInTaskLists,
  selectLists,
  type ListOwner,
  type TaskLists,
} from "./lists";
export { recordTaskEvent } from "./record";
export * from "./projects";
export type { IncompleteTask, TaskRequirements } from "./requirements";
export * from "./reschedule";
export * from "./rules";
export * from "./schedule";
export * from "./search";
export * from "./sections";
export { resolveShortId } from "./resolve-short-id";
export {
  parseShortId,
  selectByShortId,
  selectShortIds,
  toResolved,
  type ResolvedShortId,
  type ShortIdMatch,
  type ShortIdScope,
} from "./short-id";
export type { Subtree, SubtreeRefusal } from "./subtree";
export { DEADLINE_END_SQL, entryActor, type EntryActor } from "./sql";
export * from "./trash";
export * from "./versions";
export * from "./view";
export * from "./workspace";

/**
 * Tasks. A task is one object of the workspace, its assignments make it part of projects: reading
 * needs project.view and changing project.edit in one of them. Inactive catalog entries stay where
 * they are used, but cannot be chosen anew.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Task = TaskDependencies &
  TaskHierarchy &
  TaskProjects &
  TaskRequirements & {
    id: string;
    /** Like WEB-12, of a project that the actor sees. */
    shortId: string;
    title: string;
    /** Markdown, untrusted. A list may show it as it was up to a minute ago. */
    description: string;
    /** Of the description next to it. */
    descriptionRevision: number;
    status: string;
    statusCategory: StatusCategory;
    type: string | null;
    priority: Priority;
    milestone: boolean;
    labels: string[];
    assignee: string | null;
    agent: TaskAgent | null;
    planned: TaskDate | null;
    deadline: TaskDate | null;
    customFields: FieldValues;
    claim: Claim | null;
    attachments: TaskAttachment[];
    version: number;
    /** Calendar date of the last change in UTC. */
    updatedOn: string;
    /** Calendar date of the creation in UTC. */
    createdOn: string;
    // Who worked when is only shown with project.history, null without it.
    createdBy: string | null;
    createdByToken: string | null;
    createdAt: string | null;
    updatedAt: string | null;
  };
export type TaskField = keyof Task;

const taskDate = (name: string) =>
  `CASE WHEN t.${name}_at IS NOT NULL
        THEN json_build_object('at', ${instant(`t.${name}_at`)}, 'timeZone', t.${name}_time_zone)
        WHEN t.${name}_date IS NOT NULL
        THEN json_build_object('date', to_char(t.${name}_date, 'YYYY-MM-DD')) END`;
const CAN_EDIT = "app.has_task_permission(t.id, 'project.edit')";
/** Whether the actor may see who worked when on the task t, asked once for all fields. */
const RIGHTS_SQL = `(SELECT app.has_task_permission(t.id, 'project.history') AS sees OFFSET 0) r`;
const forHistory = (value: string) => `CASE WHEN r.sees THEN ${value} END`;

const FIELD_SQL: Record<TaskField, string> = {
  id: "t.id",
  shortId: shortIdSql("t.id"),
  title: "t.title",
  description: "t.description",
  descriptionRevision: "t.description_revision",
  status: "t.status_id",
  statusCategory: "s.category",
  type: "t.type_id",
  priority: "t.priority",
  milestone: "t.milestone",
  labels: `(SELECT COALESCE(json_agg(l.id ORDER BY l.position, l.id), '[]'::json)
              FROM task_label tl JOIN label l ON l.id = tl.label_id WHERE tl.task_id = t.id)`,
  assignee: "t.assignee_id",
  agent: AGENT_SQL,
  planned: taskDate("planned"),
  deadline: taskDate("deadline"),
  customFields: fieldValuesSql("task_id", "t.id"),
  ...DEPENDENCY_SQL,
  ...HIERARCHY_SQL,
  ...PROJECT_SQL,
  ...REQUIREMENT_SQL,
  claim: CLAIM_SQL,
  attachments: ATTACHMENT_SQL,
  version: "t.version",
  updatedOn: utcDate("t.updated_at"),
  createdOn: utcDate("t.created_at"),
  createdBy: forHistory("t.created_by"),
  createdByToken: forHistory("t.created_by_token"),
  createdAt: forHistory(instant("t.created_at")),
  updatedAt: forHistory(instant("t.updated_at")),
};
export const TASK_FIELDS = Object.keys(FIELD_SQL) as TaskField[];

/** What only a list tells, because it belongs to the place of the task in the project. */
export type ListedTask = Task & {
  section: string | null;
  position: string;
  placementVersion: number;
  /** Fields that the project uses and that do not count for the task: it only shows a task of the team. */
  hiddenFields: string[];
};
export type ListField = keyof ListedTask;
/** SQL for that of the task and project of the task_project tp. */
export const HIDDEN_FIELDS_SQL = `CASE WHEN tp.grants THEN '[]'::json ELSE (
  SELECT COALESCE(json_agg(b.definition_id ORDER BY b.definition_id), '[]'::json) FROM project_field b
   WHERE b.project_id = tp.project_id AND b.target = 'task' AND NOT EXISTS (
     SELECT 1 FROM task_project o JOIN project_field ob ON ob.project_id = o.project_id
      WHERE o.task_id = tp.task_id AND o.grants
        AND ob.definition_id = b.definition_id AND ob.target = 'task')) END`;
const LIST_SQL: Record<ListField, string> = {
  ...FIELD_SQL,
  section: "tp.section_id",
  position: "tp.position::text",
  placementVersion: "tp.version",
  hiddenFields: HIDDEN_FIELDS_SQL,
};

const columns = (fields: readonly ListField[], sql = LIST_SQL) =>
  fields.map((field) => `${sql[field]} AS "${field}"`).join(", ");
/** Of single tasks. */
const CURRENT_SQL = { ...LIST_SQL, ...CURRENT_DESCRIPTION_SQL };

/** For operations with a transaction of their own; the pages and the API use getTask. */
export async function selectTask(
  client: PoolClient,
  taskId: string,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<Partial<Task> | null> {
  const result = await client.query<Partial<Task>>(
    `SELECT ${columns(fields, CURRENT_SQL)}
       FROM task t JOIN task_status s ON s.id = t.status_id CROSS JOIN LATERAL ${RIGHTS_SQL}
      WHERE t.id = $1`,
    [taskId],
  );
  const task = result.rows[0];
  if (!task) return null;
  await describeMissing(client, [{ id: taskId, task }]);
  return task;
}

/** The same for several tasks, in no order. Those the actor does not see are left out. */
export async function selectTasks(
  client: PoolClient,
  taskIds: string[],
  fields: readonly TaskField[],
): Promise<Partial<Task>[]> {
  const result = await client.query<Partial<Task>>(
    `SELECT ${columns(fields, CURRENT_SQL)}
       FROM task t JOIN task_status s ON s.id = t.status_id CROSS JOIN LATERAL ${RIGHTS_SQL}
      WHERE t.id = ANY ($1::uuid[])`,
    [taskIds],
  );
  return result.rows;
}

/** The named fields of a task; null when the actor sees it in none of its projects. */
export function getTask(
  actor: Actor,
  taskId: string,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<Partial<Task> | null> {
  if (!UUID.test(taskId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectTask(client, taskId, fields),
  );
}

/**
 * Where a page ended. key is the sort key of the last task, null when its custom field is empty.
 * For the order of creation it is always null: the time never changes and is looked up by the id,
 * because readers may not learn it.
 */
export type TaskCursor = { key: string | null; id: string };

export type ListTasksResult =
  | { status: "ok"; items: Partial<ListedTask>[]; next: TaskCursor | null }
  | { status: "not_found" | "invalid_cursor" }
  | InvalidTask;

const CREATED_KEY = micros("t.created_at");

/** The sort key as bigint. Tasks without a deadline come last in both directions. */
export function sortKey(
  sort: Exclude<TaskSort, "position">,
  descending: boolean,
  exact: boolean,
): string {
  switch (sort) {
    case "createdAt":
      return CREATED_KEY;
    case "updatedAt":
      return exact ? micros("t.updated_at") : utcDayKey("t.updated_at");
    case "priority":
      return "array_position(enum_range(NULL::task_priority), t.priority)::bigint";
    case "deadline": {
      const last = descending ? "-9223372036854775808" : "9223372036854775807";
      return `COALESCE(${micros(DEADLINE_END_SQL)}, '${last}'::bigint)`;
    }
  }
}

const KEY_PATTERN: Record<FieldSort["type"], RegExp> = {
  bigint: /^-?\d{1,18}$|^9223372036854775807$|^-9223372036854775808$/,
  "double precision": /^-?\d{1,20}(\.\d{1,20})?(e[+-]\d{1,3})?$/,
  numeric: /^-?\d{1,400}(\.\d{1,400})?$/,
  text: new RegExp(`^[^\0]{0,${TEXT_KEY_LENGTH}}$`, "su"),
};
/** Whether the database can read the key of a cursor. */
export const isSortKey = (type: FieldSort["type"], key: string) =>
  KEY_PATTERN[type].test(key) &&
  key.isWellFormed() &&
  (type !== "double precision" || Number.isFinite(Number(key)));

/** How the tasks of a project are ordered; null for a field that is not one of them. */
export async function projectOrder(
  client: PoolClient,
  projectId: string,
  sort: TaskOrder,
  descending: boolean,
  parameter: Parameter,
): Promise<FieldSort | null> {
  if (typeof sort === "object") {
    return fieldSort(client, projectId, sort.fieldId, "t.id", parameter);
  }
  if (sort === "position") return { key: "tp.position", type: "numeric" };
  const exact = await seesTimes(client, [projectId]);
  return { key: sortKey(sort, descending, exact), type: "bigint" };
}

/** The tasks of a project. A change of the order needs a new start without after. */
export function listTasksPage(
  actor: Actor,
  projectId: string,
  input: {
    filter: TaskFilter;
    sort: TaskOrder;
    descending: boolean;
    limit: number;
    after: TaskCursor | null;
    fields: readonly ListField[];
  },
): Promise<ListTasksResult> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return { status: "not_found" as const };
    }
    const { after, descending, sort } = input;
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await filteredTasksSql(
      client,
      projectId,
      {
        ...input.filter,
        assignee: input.filter.assignee?.map((id) =>
          id === "me" ? actor.accountId : id,
        ),
      },
      parameter,
    );
    if (matching.status === "invalid") return matching;

    const order = await projectOrder(
      client,
      projectId,
      sort,
      descending,
      parameter,
    );
    if (!order) {
      return {
        status: "invalid" as const,
        field: "sort",
        message: "Not a field of the tasks in this project.",
      };
    }

    let behind = "";
    if (after) {
      let last = after.key;
      if (sort === "createdAt") {
        const found = await client.query<{ key: string | null }>(
          `SELECT ${micros("app.task_created_at($1)")}::text AS key`,
          [after.id],
        );
        last = found.rows[0]?.key ?? null;
      }
      if (
        last === null ? typeof sort !== "object" : !isSortKey(order.type, last)
      ) {
        return { status: "invalid_cursor" as const };
      }
      const compare = descending ? "<" : ">";
      const id = `${parameter(after.id)}::uuid`;
      // Empty keys come last in both directions.
      behind =
        last === null
          ? `AND ${order.key} IS NULL AND t.id ${compare} ${id}`
          : `AND (${order.key} IS NULL
               OR (${order.key}, t.id) ${compare} (${parameter(last)}::${order.type}, ${id}))`;
    }

    const direction = descending ? "DESC" : "ASC";
    // One extra row tells whether another page follows.
    const result = await client.query<
      { json: Partial<ListedTask> } & TaskCursor
    >(
      `SELECT t.id, (${order.key})::text AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(input.fields)} FROM ${RIGHTS_SQL}) f) AS json
         ${matching.from}
          ${behind}
        ORDER BY ${order.key} ${direction} NULLS LAST, t.id ${direction}
        LIMIT ${parameter(input.limit + 1)}`,
      values,
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    await describeMissing(
      client,
      page.map(({ id, json }) => ({ id, task: json })),
    );
    return {
      status: "ok" as const,
      items: page.map(({ json }) => json),
      next:
        last && result.rows.length > input.limit
          ? { key: sort === "createdAt" ? null : last.key, id: last.id }
          : null,
    };
  });
}

type Content = {
  title?: string;
  description?: string;
  priority?: Priority;
  milestone?: boolean;
  planned?: TaskDate | null;
  deadline?: TaskDate | null;
};
type References = {
  status?: string;
  type?: string | null;
  labels?: string[];
  assignee?: string | null;
  /** Id of an own one, or "me" for the one that acts. */
  agent?: string | null;
};
/** Keys that are not set stay as they are. */
export type TaskChange = Content &
  References & {
    /** New values by field id, null empties a field. */
    customFields?: Record<string, unknown>;
  };

export type InvalidTask = { status: "invalid"; field: string; message: string };

const invalid = (field: keyof Task, message: string): InvalidTask => ({
  status: "invalid",
  field,
  message,
});

/** For operations with a transaction of their own, like assignments. */
export function checkContent(input: Content): Content | InvalidTask {
  const content: Content = {};
  if (input.title !== undefined) {
    const title = normalizeTitle(input.title);
    if (title === null) {
      return invalid(
        "title",
        `The title is empty or longer than ${TITLE_MAX_LENGTH} characters.`,
      );
    }
    content.title = title;
  }
  if (input.description !== undefined) {
    if (!isDescription(input.description)) return INVALID_DESCRIPTION;
    content.description = input.description;
  }
  if (input.priority !== undefined) content.priority = input.priority;
  if (input.milestone !== undefined) content.milestone = input.milestone;
  for (const field of ["planned", "deadline"] as const) {
    const raw = input[field];
    if (raw === undefined) continue;
    const value = raw && normalizeTaskDate(raw);
    if (raw && !value) {
      return invalid(
        field,
        "Expected a calendar date, or an instant with offset and an IANA time zone.",
      );
    }
    content[field] = value;
  }
  return content;
}

/**
 * Checks references that are chosen anew, also ahead of the change that will use them. of: whose lists the status and
 * the type have to be in.
 */
export async function checkReferences(
  client: PoolClient,
  workspaceId: string,
  projectIds: string[],
  of: ListOwner,
  chosen: References,
): Promise<InvalidTask | null> {
  const { labels, assignee } = chosen;
  for (const field of ["status", "type"] as const) {
    const id = chosen[field];
    if (id === undefined || id === null) continue;
    const refused = await refuseEntry(client, workspaceId, of, field, id);
    if (refused) return invalid(field, refused);
  }
  if (
    labels &&
    labels.length > 0 &&
    !(await areActive(client, "labels", workspaceId, labels))
  ) {
    return invalid("labels", "Only active labels of this workspace.");
  }
  if (assignee) {
    const editor = UUID.test(assignee)
      ? await client.query(
          `SELECT 1 FROM unnest($2::uuid[]) AS p (id)
            WHERE $1::uuid IN (SELECT app.accounts_with_permission(p.id, 'project.edit'))`,
          [assignee, projectIds],
        )
      : null;
    if (!editor?.rows[0]) {
      return invalid(
        "assignee",
        "Only an account that may edit tasks in a project of this task.",
      );
    }
  }
  return null;
}

/**
 * The lock that app.check_task_agent takes. Before the task is locked, because whoever ends a right of the account
 * takes it first and then the tasks.
 */
async function lockForAgent(
  client: PoolClient,
  actor: Actor,
  agent: string | null | undefined,
): Promise<void> {
  if (agent) {
    // That of the agent: one of the workspace has an account of its own.
    await client.query(
      "SELECT app.lock_assignee(COALESCE((SELECT a.user_id FROM agent a WHERE a.id::text = lower($2)), $1::uuid))",
      [actor.accountId, agent],
    );
  }
}

/** Columns and values of the given content and references, labels aside. */
export function assignments(change: Content & References): [string, unknown][] {
  const set: [string, unknown][] = [];
  if (change.title !== undefined) set.push(["title", change.title]);
  if (change.description !== undefined)
    set.push(["description", change.description]);
  if (change.priority !== undefined) set.push(["priority", change.priority]);
  if (change.milestone !== undefined) set.push(["milestone", change.milestone]);
  if (change.status !== undefined) set.push(["status_id", change.status]);
  if (change.type !== undefined) set.push(["type_id", change.type]);
  if (change.assignee !== undefined) set.push(["assignee_id", change.assignee]);
  if (change.agent !== undefined) set.push(["agent_id", change.agent]);
  for (const name of ["planned", "deadline"] as const) {
    const value = change[name];
    if (value === undefined) continue;
    const timed = value && "at" in value ? value : null;
    set.push(
      [`${name}_date`, value && "date" in value ? value.date : null],
      [`${name}_at`, timed?.at ?? null],
      [`${name}_time_zone`, timed?.timeZone ?? null],
    );
  }
  return set;
}

async function addLabels(
  client: PoolClient,
  workspaceId: string,
  taskId: string,
  labels: string[],
): Promise<void> {
  if (labels.length === 0) return;
  await client.query(
    `INSERT INTO task_label (task_id, workspace_id, label_id)
     SELECT $1::uuid, $2::uuid, unnest($3::uuid[])`,
    [taskId, workspaceId, labels],
  );
}

/**
 * Those of the projects that count for a task in all of them, for its fields and for who can be assigned:
 * next to one of the team none in a personal area does.
 */
async function selectCounting(
  client: PoolClient,
  projectIds: string[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT p.id FROM place p
      WHERE p.id = ANY ($1::uuid[])
        AND (p.area_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM place o WHERE o.id = ANY ($1::uuid[]) AND o.area_id IS NULL))`,
    [projectIds],
  );
  return rows.map(({ id }) => id);
}

const distinct = (ids: string[]) => [
  ...new Set(ids.map((id) => id.toLowerCase())),
];

/**
 * Writes a new task into these projects. The caller has checked project.edit in each of them. Without
 * defaults a field that is not named stays empty.
 */
export async function insertTask(
  client: PoolClient,
  actor: Actor,
  place: { workspaceId: string; projectIds: string[]; parentId?: string },
  input: TaskChange & { title: string },
  { applyDefaults } = { applyDefaults: true },
): Promise<{ status: "created"; task: Task } | InvalidTask | IncompleteTask> {
  const content = checkContent(input);
  if ("status" in content) return content;
  const { workspaceId, projectIds, parentId } = place;
  const counting = await selectCounting(client, projectIds);
  // Where app.number_tasks says that it was created, which decides on its lists.
  const origin = projectIds.find((id) => counting.includes(id))!;
  await holdLists(client, origin);
  const labels = distinct(input.labels ?? []);
  const refused = await checkReferences(
    client,
    workspaceId,
    counting,
    { projectId: origin },
    {
      status: input.status,
      type: input.type,
      assignee: input.assignee,
      labels,
    },
  );
  if (refused) return refused;
  await lockForAgent(client, actor, input.agent);
  const agent = input.agent
    ? await resolveAgent(client, input.agent, null, counting)
    : undefined;
  if (agent?.status === "invalid") return agent;
  const fields = await checkFieldValues(client, {
    workspaceId,
    projectIds: counting,
    target: "task",
    values: input.customFields,
    current: {},
    applyDefaults,
  });
  if (fields.status === "invalid") return fields;
  let status = input.status;
  if (status !== undefined) {
    const values = Object.fromEntries(
      fields.changes.map(({ field, value }) => [field.id, value]),
    );
    const of = { projectIds: counting };
    const incomplete = await refuseDone(client, status, of, values);
    if (incomplete) return incomplete;
  } else {
    const first = await client.query<{ id: string }>(
      `SELECT ${firstOpenStatusSql("$1")} AS id`,
      [origin],
    );
    status = first.rows[0]!.id;
  }
  const id = randomUUID();
  await client.query(
    `INSERT INTO task_project (task_id, project_id, workspace_id)
     SELECT $1::uuid, unnest($2::uuid[]), $3::uuid`,
    [id, projectIds, workspaceId],
  );
  const row: [string, unknown][] = [
    ["id", id],
    ["workspace_id", workspaceId],
    ["created_by", actor.accountId],
    ["created_by_token", actor.tokenId ?? null],
    ...assignments({
      ...content,
      status,
      type: input.type,
      assignee: input.assignee,
      agent: agent?.id,
    }),
  ];
  await client.query(
    `INSERT INTO task (${row.map(([column]) => column).join(", ")})
     VALUES (${row.map((_, index) => `$${index + 1}`).join(", ")})`,
    row.map(([, value]) => value),
  );
  await addLabels(client, workspaceId, id, labels);
  await writeFieldValues(
    client,
    workspaceId,
    { column: "task_id", id },
    fields.changes,
  );
  const linked = await setTaskReferences(client, id, content.description ?? "");
  await requestMissingPreviews(
    client,
    actor,
    workspaceId,
    textLinkAddresses(content.description ?? ""),
  );
  await recordHistory(client, { id, workspaceId }, [
    { field: "created", oldValue: null, newValue: content.title },
  ]);
  if (parentId !== undefined) {
    await client.query("SELECT app.set_task_parent($1, $2)", [id, parentId]);
  }
  const task = (await selectTask(client, id)) as Task;
  await recordTask(client, task);
  if (parentId !== undefined) await recordNamedTasks(client, id, [parentId]);
  await recordLinkChanges(client, linked, id);
  return { status: "created", task };
}

export type CreateTaskResult =
  | { status: "created"; task: Task }
  | { status: "not_found" | "forbidden" }
  | InvalidTask
  | IncompleteTask;

/**
 * Creates a task in one project. Without a status it gets the first active open one of the list there, and
 * fields that are not named get their default value.
 */
export function createTask(
  actor: Actor,
  projectId: string,
  input: TaskChange & { title: string },
): Promise<CreateTaskResult> {
  return withActingAccount(actor, async (client) => {
    const project = UUID.test(projectId)
      ? await client.query<{ id: string; workspaceId: string }>(
          `SELECT id, workspace_id AS "workspaceId" FROM project WHERE id = $1`,
          [projectId],
        )
      : null;
    if (!project?.rows[0]) return { status: "not_found" as const };
    const { id, workspaceId } = project.rows[0];
    if (!(await clientHasProjectPermission(client, id, "project.edit"))) {
      return { status: "forbidden" as const };
    }
    return insertTask(client, actor, { workspaceId, projectIds: [id] }, input);
  });
}

export type ChangeTaskResult =
  | { status: "changed"; task: Task }
  | { status: "not_found" | "forbidden" }
  | InvalidTask
  | IncompleteTask
  /** With `current` when it is the description that cannot be joined with what others wrote. */
  | (VersionConflict & { current?: CurrentDescription });

export type CurrentDescription = Pick<
  Task,
  "description" | "descriptionRevision"
>;

/** Changes what is given. Without an actual change the version stays. */
export async function changeTask(
  actor: Actor,
  taskId: string,
  change: TaskChange & { version: number },
  options?: ChangeOptions,
): Promise<ChangeTaskResult> {
  const prepared = await prepareTaskChange(actor, taskId, change, options);
  // The other answers are only for a change that names the revision of the description.
  return (await storeTaskChange(actor, prepared)) as ChangeTaskResult;
}

export type StoreTaskResult =
  ChangeTaskResult | (DescriptionRefusal & { current: CurrentDescription });

/**
 * The second step of a change. A description that comes with its revision does not count for the
 * version of the task and reaches app.task with a job. Any other one is a change of the task like
 * those of its other fields.
 */
export async function storeTaskChange(
  actor: Actor,
  prepared: PreparedTaskChange,
): Promise<StoreTaskResult> {
  const { taskId } = prepared;
  const { version, descriptionRevision, ...change } = prepared.change;
  const checked = checkContent(change);
  if ("status" in checked) return checked;
  const { description, ...content } = checked;
  const hasRevision = descriptionRevision !== undefined;
  if (hasRevision && description === undefined) {
    return invalid("descriptionRevision", "It belongs to a description.");
  }
  if (
    version === undefined &&
    !(
      hasRevision &&
      Object.entries(change).every(
        ([key, value]) => key === "description" || value === undefined,
      )
    )
  ) {
    return invalid(
      "version",
      "The version this change is based on is missing.",
    );
  }
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    await lockForAgent(client, actor, change.agent);
    if (description !== undefined) {
      // Locks nothing without the right to edit, which the next step answers. Without a version
      // only against its removal, so that writers do not wait for each other here.
      await client.query(
        `SELECT 1 FROM task WHERE id = $1 FOR ${version === undefined ? "KEY SHARE" : "UPDATE"}`,
        [taskId],
      );
    }
    const access = await client.query<{
      workspaceId: string;
      editable: boolean;
      /** Of the description in app.task, which may be behind. */
      followed: number;
    }>(
      `SELECT t.workspace_id AS "workspaceId", ${CAN_EDIT} AS editable,
              t.description_revision AS followed
         FROM task t WHERE t.id = $1`,
      [taskId],
    );
    if (!access.rows[0]) return { status: "not_found" as const };
    const { workspaceId, editable, followed } = access.rows[0];
    if (!editable) return { status: "forbidden" as const };
    if (version !== undefined) {
      const conflict = await lockVersion(client, "task", taskId, version);
      if (conflict) return conflict;
    }

    const before = (await selectTask(client, taskId)) as Task;
    const projects = await client.query<{ id: string }>(
      "SELECT project_id AS id FROM task_project WHERE task_id = $1 AND grants ORDER BY project_id",
      [taskId],
    );
    const projectIds = projects.rows.map(({ id }) => id);
    const status = change.status?.toLowerCase();
    const type = change.type?.toLowerCase() ?? change.type;
    const assignee = change.assignee?.toLowerCase() ?? change.assignee;
    const labels = change.labels && distinct(change.labels);
    const added = labels?.filter((id) => !before.labels.includes(id)) ?? [];
    const removed =
      labels && before.labels.filter((id) => !labels.includes(id));
    const refused = await checkReferences(
      client,
      workspaceId,
      projectIds,
      { taskId },
      {
        status: status === before.status ? undefined : status,
        type: type === before.type ? undefined : type,
        assignee: assignee === before.assignee ? undefined : assignee,
        labels: added,
      },
    );
    if (refused) return refused;
    const agent =
      change.agent === undefined
        ? undefined
        : await resolveAgent(
            client,
            change.agent,
            before.agent?.id ?? null,
            projectIds,
          );
    if (agent?.status === "invalid") return agent;
    const fields = await checkFieldValues(client, {
      workspaceId,
      projectIds,
      target: "task",
      taskId,
      values: change.customFields,
      current: before.customFields,
    });
    if (fields.status === "invalid") return fields;
    if (
      status !== undefined &&
      status !== before.status &&
      before.statusCategory !== "done"
    ) {
      const values = { ...before.customFields };
      for (const { field, value } of fields.changes) values[field.id] = value;
      // The lock on the task keeps its values and projects as they are until the end. A requirement
      // that is added at the same time counts as added afterwards: done tasks stay done.
      const incomplete = await refuseDone(client, status, { taskId }, values);
      if (incomplete) return incomplete;
    }
    // The last refusal, and nothing is written before it.
    const joined =
      description === undefined
        ? null
        : await joinDescription(client, prepared);
    if (joined?.status === "invalid") return joined;
    if (joined && joined.status !== "joined") {
      const current = (await selectTask(client, taskId, [
        "description",
        "descriptionRevision",
      ])) as CurrentDescription;
      return hasRevision
        ? { status: joined.status, current }
        : {
            status: "version_conflict" as const,
            currentVersion: before.version,
            current,
          };
    }

    if (removed && removed.length > 0) {
      await client.query(
        "DELETE FROM task_label WHERE task_id = $1 AND label_id = ANY ($2::uuid[])",
        [taskId, removed],
      );
    }
    await addLabels(client, workspaceId, taskId, added);
    await writeFieldValues(
      client,
      workspaceId,
      { column: "task_id", id: taskId },
      fields.changes,
    );
    const set = assignments({
      ...content,
      status,
      type,
      assignee,
      agent: agent?.id,
    });
    let text = before.description;
    let revision = before.descriptionRevision;
    const write = joined?.write;
    // With a new title the task gets an entry in app.task_version, which holds both as they are now.
    const isTitled =
      content.title !== undefined && content.title !== before.title;
    const isSaved = isTitled || (write != null && prepared.savesNow);
    // What is there so far stays a version of its own.
    if (isSaved) await saveDescription(client, taskId, { tells: true });
    if (write) {
      ({ text } = write);
      const store = () => writeDescription(client, actor, taskId, write);
      revision = await (prepared.restores
        ? withoutMentions(client, store)
        : store());
      await requestMissingPreviews(
        client,
        actor,
        workspaceId,
        textLinkAddresses(text),
      );
      if (!isSaved) await saveSoon(client, taskId);
      else if (!isTitled)
        await saveDescription(client, taskId, { tells: false });
    }
    const isCounted = write != null && !hasRevision;
    const isFollowing = isCounted || (isTitled && revision !== followed);
    if (isFollowing) {
      set.push(["description", text], ["description_revision", revision]);
    } else if (write) {
      await followSoon(client, actor, taskId);
    }
    // Labels and field values are part of the task: a new time makes the triggers count the change.
    // So it does for the description, which otherwise only follows its log.
    if (
      isCounted ||
      added.length > 0 ||
      (removed && removed.length > 0) ||
      fields.changes.length > 0
    ) {
      set.push(["updated_at", new Date()]);
    }
    if (set.length > 0) {
      await client.query(
        `UPDATE task SET ${set.map(([column], index) => `${column} = $${index + 2}`).join(", ")}
          WHERE id = $1`,
        [taskId, ...set.map(([, value]) => value)],
      );
    }
    const task = (await selectTask(client, taskId)) as Task;
    // Before anything is recorded, because the foreign keys may wait for a target.
    // shortcut: two tasks that start to link each other at the same moment can deadlock there, one
    // of the two changes then fails; lock per workspace if that shows up.
    const linked = isFollowing
      ? await setTaskReferences(client, taskId, text)
      : [];
    await recordHistory(
      client,
      { id: taskId, workspaceId },
      historyOf(
        {
          // Without a version only the description was changed here, and all else by others.
          ...(version === undefined ? task : before),
          description: isSaved && write ? write.replaced : task.description,
        },
        task,
      ),
    );
    if (task.version !== before.version) await recordTask(client, task);
    await recordLinkChanges(client, linked, taskId);
    return { status: "changed" as const, task };
  });
}
