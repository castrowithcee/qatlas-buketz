import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { StatusCategory } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  TEXT_KEY_LENGTH,
  checkFieldFilter,
  checkFieldValues,
  fieldFilterSql,
  fieldSort,
  fieldValuesSql,
  writeFieldValues,
  type FieldSort,
  type FieldValues,
  type Parameter,
} from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import { CLAIM_SQL, IS_CLAIMED_SQL, type Claim } from "./claim";
import { DEPENDENCY_SQL, type TaskDependencies } from "./dependencies";
import { historyOf, recordHistory } from "./history";
import { PROJECT_SQL, type TaskProjects } from "./projects";
import { recordTask } from "./record";
import {
  DESCRIPTION_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  isDescription,
  normalizeTaskDate,
  normalizeTitle,
  type Priority,
  type TaskDate,
  type TaskOrder,
  type TaskSort,
} from "./rules";
import { DEADLINE_END_SQL, instant, micros } from "./sql";

export * from "./claim";
export * from "./comments";
export * from "./dependencies";
export { listHistory } from "./history";
export { recordTaskEvent } from "./record";
export * from "./projects";
export * from "./rules";
export * from "./sections";
export { DEADLINE_END_SQL } from "./sql";
export * from "./trash";
export * from "./versions";
export * from "./view";

/**
 * Tasks. A task is one object of the workspace, its assignments make it part of projects: reading
 * needs project.view and changing project.edit in one of them. Inactive catalog entries stay where
 * they are used, but cannot be chosen anew.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Task = TaskDependencies &
  TaskProjects & {
    id: string;
    title: string;
    /** Markdown, untrusted. */
    description: string;
    status: string;
    statusCategory: StatusCategory;
    type: string | null;
    priority: Priority;
    labels: string[];
    assignee: string | null;
    planned: TaskDate | null;
    deadline: TaskDate | null;
    customFields: FieldValues;
    claim: Claim | null;
    version: number;
    /** Calendar date of the last change in UTC. */
    updatedOn: string;
    // Who worked when is only shown with project.edit, null without it.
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
const forEditors = (value: string) => `CASE WHEN ${CAN_EDIT} THEN ${value} END`;

const FIELD_SQL: Record<TaskField, string> = {
  id: "t.id",
  title: "t.title",
  description: "t.description",
  status: "t.status_id",
  statusCategory: "s.category",
  type: "t.type_id",
  priority: "t.priority",
  labels: `(SELECT COALESCE(json_agg(l.id ORDER BY l.position, l.id), '[]'::json)
              FROM task_label tl JOIN label l ON l.id = tl.label_id WHERE tl.task_id = t.id)`,
  assignee: "t.assignee_id",
  planned: taskDate("planned"),
  deadline: taskDate("deadline"),
  customFields: fieldValuesSql("task_id", "t.id"),
  ...DEPENDENCY_SQL,
  ...PROJECT_SQL,
  claim: CLAIM_SQL,
  version: "t.version",
  updatedOn: "to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdBy: forEditors("t.created_by"),
  createdByToken: forEditors("t.created_by_token"),
  createdAt: forEditors(instant("t.created_at")),
  updatedAt: forEditors(instant("t.updated_at")),
};
export const TASK_FIELDS = Object.keys(FIELD_SQL) as TaskField[];

/** What only a list tells, because it belongs to the place of the task in the project. */
export type ListedTask = Task & {
  section: string | null;
  position: string;
  placementVersion: number;
};
export type ListField = keyof ListedTask;
const LIST_SQL: Record<ListField, string> = {
  ...FIELD_SQL,
  section: "tp.section_id",
  position: "tp.position::text",
  placementVersion: "tp.version",
};

const columns = (fields: readonly ListField[]) =>
  fields.map((field) => `${LIST_SQL[field]} AS "${field}"`).join(", ");

/** For operations with a transaction of their own; the pages and the API use getTask. */
export async function selectTask(
  client: PoolClient,
  taskId: string,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<Partial<Task> | null> {
  const result = await client.query<Partial<Task>>(
    `SELECT ${columns(fields)}
       FROM task t JOIN task_status s ON s.id = t.status_id WHERE t.id = $1`,
    [taskId],
  );
  return result.rows[0] ?? null;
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

/** Each filter matches any of its values, several filters all have to match. */
export type TaskFilter = {
  status?: string[];
  statusCategory?: StatusCategory[];
  type?: string[];
  label?: string[];
  assignee?: string[];
  /** Field id to the accepted values, null for the empty one. */
  customFields?: Record<string, unknown[]>;
  blocked?: boolean;
  claimed?: boolean;
  /** null for the tasks without a section. */
  section?: (string | null)[];
};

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
function sortKey(
  sort: Exclude<TaskSort, "position">,
  descending: boolean,
  editor: boolean,
): string {
  switch (sort) {
    case "createdAt":
      return CREATED_KEY;
    case "updatedAt":
      return editor
        ? micros("t.updated_at")
        : "((t.updated_at AT TIME ZONE 'UTC')::date - DATE '1970-01-01')::bigint";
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
const isSortKey = (type: FieldSort["type"], key: string) =>
  KEY_PATTERN[type].test(key) &&
  key.isWellFormed() &&
  (type !== "double precision" || Number.isFinite(Number(key)));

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
    const { filter, after, descending, sort } = input;
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const any = (column: string, type: string, accepted?: string[]) =>
      accepted ? `AND ${column} = ANY (${parameter(accepted)}::${type}[])` : "";

    const checked = await checkFieldFilter(
      client,
      projectId,
      filter.customFields ?? {},
    );
    if (checked.status === "invalid") return checked;

    const order: FieldSort | null =
      typeof sort === "object"
        ? await fieldSort(client, projectId, sort.fieldId, "t.id", parameter)
        : sort === "position"
          ? { key: "tp.position", type: "numeric" }
          : {
              key: sortKey(
                sort,
                descending,
                await clientHasProjectPermission(
                  client,
                  projectId,
                  "project.edit",
                ),
              ),
              type: "bigint",
            };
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
              (SELECT row_to_json(f) FROM (SELECT ${columns(input.fields)}) f) AS json
         FROM task_project tp
         JOIN task t ON t.id = tp.task_id
         JOIN task_status s ON s.id = t.status_id
        WHERE tp.project_id = ${parameter(projectId)}
          ${any("t.status_id", "uuid", filter.status)}
          ${any("s.category", "text", filter.statusCategory)}
          ${any("t.type_id", "uuid", filter.type)}
          ${
            filter.label
              ? `AND EXISTS (SELECT 1 FROM task_label tl
                              WHERE tl.task_id = t.id ${any("tl.label_id", "uuid", filter.label)})`
              : ""
          }
          ${any("t.assignee_id", "uuid", filter.assignee)}
          ${filter.blocked === undefined ? "" : `AND ${DEPENDENCY_SQL.blocked} = ${parameter(filter.blocked)}`}
          ${filter.claimed === undefined ? "" : `AND ${IS_CLAIMED_SQL} = ${parameter(filter.claimed)}`}
          ${
            filter.section
              ? `AND (tp.section_id = ANY (${parameter(filter.section.filter((id) => id !== null))}::uuid[])
                  ${filter.section.includes(null) ? "OR tp.section_id IS NULL" : ""})`
              : ""
          }
          ${checked.filters
            .map((entry) => `AND ${fieldFilterSql(entry, "t.id", parameter)}`)
            .join(" ")}
          ${behind}
        ORDER BY ${order.key} ${direction} NULLS LAST, t.id ${direction}
        LIMIT ${parameter(input.limit + 1)}`,
      values,
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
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
  planned?: TaskDate | null;
  deadline?: TaskDate | null;
};
type References = {
  status?: string;
  type?: string | null;
  labels?: string[];
  assignee?: string | null;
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

function checkContent(input: Content): Content | InvalidTask {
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
    if (!isDescription(input.description)) {
      return invalid(
        "description",
        `The description is longer than ${DESCRIPTION_MAX_LENGTH} characters or holds characters that cannot be stored.`,
      );
    }
    content.description = input.description;
  }
  if (input.priority !== undefined) content.priority = input.priority;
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

/** Whether all of them are active entries of the workspace. */
async function areActive(
  client: PoolClient,
  table: "task_status" | "task_type" | "label",
  workspaceId: string,
  ids: string[],
): Promise<boolean> {
  if (!ids.every((id) => UUID.test(id))) return false;
  const result = await client.query<{ id: string }>(
    `SELECT id FROM ${table} WHERE workspace_id = $1 AND active AND id = ANY ($2::uuid[])`,
    [workspaceId, ids],
  );
  return result.rows.length === ids.length;
}

/** Checks references that are chosen anew. */
async function checkReferences(
  client: PoolClient,
  workspaceId: string,
  projectIds: string[],
  chosen: References,
): Promise<InvalidTask | null> {
  const { status, type, labels, assignee } = chosen;
  if (
    status !== undefined &&
    !(await areActive(client, "task_status", workspaceId, [status]))
  ) {
    return invalid("status", "Not an active status of this workspace.");
  }
  if (type && !(await areActive(client, "task_type", workspaceId, [type]))) {
    return invalid("type", "Not an active task type of this workspace.");
  }
  if (
    labels &&
    labels.length > 0 &&
    !(await areActive(client, "label", workspaceId, labels))
  ) {
    return invalid("labels", "Only active labels of this workspace.");
  }
  if (assignee) {
    const editor = UUID.test(assignee)
      ? await client.query(
          `SELECT m.user_id FROM project_member m
             JOIN role_permission p ON p.role_id = m.role_id AND p.permission = 'project.edit'
            WHERE m.user_id = $1 AND m.project_id = ANY ($2::uuid[])`,
          [assignee, projectIds],
        )
      : null;
    if (!editor?.rows[0]) {
      return invalid(
        "assignee",
        "Only a member who may edit tasks in a project of this task.",
      );
    }
  }
  return null;
}

/** Columns and values of the given content and references, labels aside. */
function assignments(change: Content & References): [string, unknown][] {
  const set: [string, unknown][] = [];
  if (change.title !== undefined) set.push(["title", change.title]);
  if (change.description !== undefined)
    set.push(["description", change.description]);
  if (change.priority !== undefined) set.push(["priority", change.priority]);
  if (change.status !== undefined) set.push(["status_id", change.status]);
  if (change.type !== undefined) set.push(["type_id", change.type]);
  if (change.assignee !== undefined) set.push(["assignee_id", change.assignee]);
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

const distinct = (ids: string[]) => [
  ...new Set(ids.map((id) => id.toLowerCase())),
];

export type CreateTaskResult =
  | { status: "created"; task: Task }
  | { status: "not_found" | "forbidden" }
  | InvalidTask;

/**
 * Creates a task in one project. Without a status it gets the first active open one, and fields
 * that are not named get their default value.
 */
export async function createTask(
  actor: Actor,
  projectId: string,
  input: TaskChange & { title: string },
): Promise<CreateTaskResult> {
  const content = checkContent(input);
  if ("status" in content) return content;
  return withActingAccount(actor, async (client) => {
    const project = UUID.test(projectId)
      ? await client.query<{ id: string; workspaceId: string }>(
          `SELECT id, workspace_id AS "workspaceId" FROM project WHERE id = $1`,
          [projectId],
        )
      : null;
    if (!project?.rows[0]) return { status: "not_found" as const };
    const { id: project_id, workspaceId } = project.rows[0];
    if (
      !(await clientHasProjectPermission(client, project_id, "project.edit"))
    ) {
      return { status: "forbidden" as const };
    }
    const labels = distinct(input.labels ?? []);
    const refused = await checkReferences(client, workspaceId, [project_id], {
      status: input.status,
      type: input.type,
      assignee: input.assignee,
      labels,
    });
    if (refused) return refused;
    const fields = await checkFieldValues(client, {
      workspaceId,
      projectIds: [project_id],
      target: "task",
      values: input.customFields,
      current: {},
      applyDefaults: true,
    });
    if (fields.status === "invalid") return fields;
    let status = input.status;
    if (status === undefined) {
      const first = await client.query<{ id: string }>(
        `SELECT id FROM task_status WHERE workspace_id = $1 AND active AND category = 'open'
          ORDER BY position, id LIMIT 1`,
        [workspaceId],
      );
      status = first.rows[0]!.id;
    }
    const id = randomUUID();
    await client.query(
      "INSERT INTO task_project (task_id, project_id, workspace_id) VALUES ($1, $2, $3)",
      [id, project_id, workspaceId],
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
    const task = (await selectTask(client, id)) as Task;
    await recordHistory(client, { id, workspaceId }, [
      { field: "created", oldValue: null, newValue: task.title },
    ]);
    await recordTask(client, task);
    return { status: "created" as const, task };
  });
}

export type ChangeTaskResult =
  | { status: "changed"; task: Task }
  | { status: "not_found" | "forbidden" }
  | InvalidTask
  | VersionConflict;

/** Changes what is given. Without an actual change the version stays. */
export async function changeTask(
  actor: Actor,
  taskId: string,
  { version, ...change }: TaskChange & { version: number },
): Promise<ChangeTaskResult> {
  const content = checkContent(change);
  if ("status" in content) return content;
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const access = await client.query<{
      workspaceId: string;
      editable: boolean;
    }>(
      `SELECT t.workspace_id AS "workspaceId", ${CAN_EDIT} AS editable FROM task t WHERE t.id = $1`,
      [taskId],
    );
    if (!access.rows[0]) return { status: "not_found" as const };
    const { workspaceId, editable } = access.rows[0];
    if (!editable) return { status: "forbidden" as const };
    const conflict = await lockVersion(client, "task", taskId, version);
    if (conflict) return conflict;

    const before = (await selectTask(client, taskId)) as Task;
    const projects = await client.query<{ id: string }>(
      "SELECT project_id AS id FROM task_project WHERE task_id = $1 ORDER BY project_id",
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
    const refused = await checkReferences(client, workspaceId, projectIds, {
      status: status === before.status ? undefined : status,
      type: type === before.type ? undefined : type,
      assignee: assignee === before.assignee ? undefined : assignee,
      labels: added,
    });
    if (refused) return refused;
    const fields = await checkFieldValues(client, {
      workspaceId,
      projectIds,
      target: "task",
      values: change.customFields,
      current: before.customFields,
    });
    if (fields.status === "invalid") return fields;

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
    const set = assignments({ ...content, status, type, assignee });
    // Labels and field values are part of the task: a new time makes the triggers count the change.
    if (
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
    if (task.version !== before.version) {
      await recordHistory(
        client,
        { id: taskId, workspaceId },
        historyOf(before, task),
      );
      await recordTask(client, task);
    }
    return { status: "changed" as const, task };
  });
}
