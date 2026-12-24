import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  notInScope,
  workspaceFieldGroup,
  workspaceFieldSort,
  type FieldSort,
  type Parameter,
} from "@/lib/fields";
import { GROUP_SQL, type TaskGroup } from "./counts";
import {
  workspaceTasksSql,
  type WorkspaceTaskFilter,
  type WorkspaceTasksSql,
} from "./filter";
import {
  isSortKey,
  selectTasks,
  sortKey,
  type InvalidTask,
  type Task,
  type TaskCursor,
  type TaskField,
} from "./index";
import { describeMissing } from "./requirements";
import {
  PRIORITIES,
  type TaskOrder,
  type WorkspaceTaskGrouping,
} from "./rules";
import {
  DEADLINE_END_SQL,
  DEADLINE_PERIOD_SQL,
  DUE_GROUP_SQL,
  micros,
} from "./sql";

/**
 * The tasks of all projects in a workspace that the actor sees, each of them once. They are found
 * through the views of the migration "aufgaben_im_workspace", which ask for the visible places as a
 * set, and read under row level security.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the account is a member; prepares the transaction for the queries over all projects. */
export async function openWorkspace(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId)) return false;
  // The work_mem lets the planner hash what belongs to all tasks instead of looking it up per task.
  const result = await client.query<{ allowed: boolean }>(
    "SELECT app.is_workspace_member($1) AS allowed, set_config('work_mem', '64MB', true)",
    [workspaceId],
  );
  return result.rows[0]!.allowed;
}

type KeyType = FieldSort["type"] | "timestamptz" | "task_priority";
type Order = {
  key: string;
  type: KeyType;
  /** Whether tasks can be without a key. They come last in both directions. */
  nullable: boolean;
  join?: string;
  joinsPlaced?: boolean;
};

export async function workspaceOrder(
  client: PoolClient,
  workspaceId: string,
  matching: WorkspaceTasksSql,
  sort: TaskOrder,
  descending: boolean,
  parameter: Parameter,
): Promise<Order | null> {
  if (typeof sort === "object") {
    const order = await workspaceFieldSort(
      client,
      workspaceId,
      sort.fieldId,
      "t.id",
      parameter,
    );
    return order && { ...order, nullable: true };
  }
  switch (sort) {
    // As it is, for the index.
    case "createdAt":
      return { key: "t.created_at", type: "timestamptz", nullable: false };
    case "priority":
      return { key: "t.priority", type: "task_priority", nullable: false };
    case "deadline":
      return { key: DEADLINE_END_SQL, type: "timestamptz", nullable: true };
    case "updatedAt": {
      // Exact only with the history in every project that counts, the order tells the time too.
      const result = await client.query<{ exact: boolean }>(
        `SELECT NOT EXISTS (SELECT unnest($1::uuid[])
                            EXCEPT SELECT app.places_with_permission('project.history')) AS exact`,
        [matching.places],
      );
      return result.rows[0]!.exact
        ? { key: "t.updated_at", type: "timestamptz", nullable: false }
        : {
            key: sortKey(sort, descending, false),
            type: "bigint",
            nullable: false,
          };
    }
    case "position":
      return {
        key: "placement.position",
        type: "numeric",
        nullable: false,
        join: `JOIN (SELECT tp.task_id, min(tp.position) AS position FROM task_project tp
                      WHERE ${matching.placed()} GROUP BY tp.task_id) placement
                 ON placement.task_id = t.id`,
        joinsPlaced: true,
      };
  }
}

/** SQL of the key as it travels in the cursor. An instant is a number of microseconds there. */
const travelling = (type: KeyType, key: string) =>
  `(${type === "timestamptz" ? micros(key) : key})::text`;
const arrived = (type: KeyType, placeholder: string) =>
  type === "timestamptz"
    ? `('epoch'::timestamptz + ${placeholder}::bigint * interval '1 microsecond')`
    : `${placeholder}::${type}`;
function isKey(type: KeyType, key: string): boolean {
  switch (type) {
    // What lies far outside of every deadline would be out of range for the database.
    case "timestamptz":
      return /^-?\d{1,17}$|^\d{18}$/.test(key);
    case "task_priority":
      return (PRIORITIES as readonly string[]).includes(key);
    default:
      return isSortKey(type, key);
  }
}

/** The condition on k for what comes behind the cursor, null when that is not valid. */
async function behindSql(
  client: PoolClient,
  { key: last, id }: TaskCursor,
  sort: TaskOrder,
  { type, nullable }: Order,
  descending: boolean,
  parameter: Parameter,
): Promise<string | null> {
  let key = last;
  if (sort === "createdAt") {
    const found = await client.query<{ key: string | null }>(
      `SELECT ${micros("app.task_created_at($1)")}::text AS key`,
      [id],
    );
    key = found.rows[0]?.key ?? null;
  }
  if (key === null ? !nullable : !isKey(type, key)) return null;
  const compare = descending ? "<" : ">";
  const lastId = `${parameter(id)}::uuid`;
  if (key === null) return `k.key IS NULL AND k.id ${compare} ${lastId}`;
  return `${nullable ? "k.key IS NULL OR " : ""}
    (k.key, k.id) ${compare} (${arrived(type, parameter(key))}, ${lastId})`;
}

/** Filters whose number of matches the planner cannot know. */
const hasUncertainFilter = (filter: WorkspaceTaskFilter) =>
  [
    filter.label,
    filter.deadline,
    filter.customFields,
    filter.blocked,
    filter.claimed,
    filter.incomplete,
    filter.section,
    filter.parent,
  ].some((value) => value !== undefined);

export type ListWorkspaceTasksResult =
  | { status: "ok"; items: Partial<Task>[]; next: TaskCursor | null }
  | { status: "not_found" | "invalid_cursor" }
  | InvalidTask;

/**
 * Like listTasksPage for all projects of a workspace. Of a task in several projects the smallest
 * position counts. The place in a project is no field here, because a task can have several.
 */
export function listWorkspaceTasksPage(
  actor: Actor,
  workspaceId: string,
  input: {
    filter: WorkspaceTaskFilter;
    sort: TaskOrder;
    descending: boolean;
    limit: number;
    after: TaskCursor | null;
    fields: readonly TaskField[];
  },
): Promise<ListWorkspaceTasksResult> {
  return withActingAccount(actor, async (client) => {
    if (!(await openWorkspace(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const { after, descending, fields, filter, sort } = input;
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await workspaceTasksSql(
      client,
      actor,
      workspaceId,
      filter,
      parameter,
    );
    if (matching.status === "invalid") return matching;
    const order = await workspaceOrder(
      client,
      workspaceId,
      matching,
      sort,
      descending,
      parameter,
    );
    if (!order) {
      return {
        status: "invalid" as const,
        field: "sort",
        message: notInScope({ workspaceId }),
      };
    }
    const behind =
      after &&
      (await behindSql(client, after, sort, order, descending, parameter));
    if (after && !behind) return { status: "invalid_cursor" as const };

    const direction = descending ? "DESC" : "ASC";
    // OFFSET 0 has all matches found before they are sorted. Going through the tasks in their order
    // until the page is full only pays when enough of them match, so not with a filter that may
    // match hardly any.
    const fence =
      sort === "createdAt" && !hasUncertainFilter(filter) ? "" : "OFFSET 0";
    // The outer query keeps the order of the subquery. One extra row tells whether another page
    // follows.
    const { rows } = await client.query<{ id: string; key: string | null }>(
      `SELECT p.id, ${travelling(order.type, "p.key")} AS key
         FROM (SELECT k.id, k.key
                 FROM (SELECT t.id, ${order.key} AS key
                         ${matching.from(order.join, order.joinsPlaced)}
                       ${fence}) k
                ${behind ? `WHERE ${behind}` : ""}
                ORDER BY k.key ${direction} ${order.nullable ? "NULLS LAST" : ""}, k.id ${direction}
                LIMIT ${parameter(input.limit + 1)}) p`,
      values,
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);

    const tasks = new Map(
      (
        await selectTasks(
          client,
          page.map(({ id }) => id),
          [...new Set<TaskField>(["id", ...fields])],
        )
      ).map((task) => [task.id!, task]),
    );
    // One that was deleted between the two statements is gone.
    const found = page.flatMap(({ id }) => {
      const task = tasks.get(id);
      return task ? [{ id, task }] : [];
    });
    await describeMissing(client, found);
    return {
      status: "ok" as const,
      items: found.map(({ task }) => {
        if (!fields.includes("id")) delete task.id;
        return task;
      }),
      next:
        last && rows.length > input.limit
          ? { key: sort === "createdAt" ? null : last.key, id: last.id }
          : null,
    };
  });
}

export type CountWorkspaceTasksResult =
  { status: "ok"; groups: TaskGroup[] } | { status: "not_found" } | InvalidTask;

/**
 * How many tasks of listWorkspaceTasksPage with the same filter fall into each group, empty ones
 * left out. A task counts in each of its projects and sections that the filter lets through.
 */
export function countWorkspaceTaskGroups(
  actor: Actor,
  workspaceId: string,
  input: {
    filter: WorkspaceTaskFilter;
    /** "due" is for the pages only. */
    groupBy: WorkspaceTaskGrouping | "due";
  },
): Promise<CountWorkspaceTasksResult> {
  return withActingAccount(actor, async (client) => {
    if (!(await openWorkspace(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await workspaceTasksSql(
      client,
      actor,
      workspaceId,
      input.filter,
      parameter,
    );
    if (matching.status === "invalid") return matching;
    const group = await groupOf(
      client,
      workspaceId,
      matching,
      input.groupBy,
      parameter,
    );
    if (!group) {
      return {
        status: "invalid" as const,
        field: "groupBy",
        message:
          "Not a single_select, person or checkbox field of the tasks in a project the account sees.",
      };
    }
    const result = await client.query<TaskGroup>(
      `SELECT to_jsonb(g.value) AS value, count(*)::integer AS count
         FROM (${group}) g
        GROUP BY g.value
        ORDER BY g.value NULLS LAST`,
      values,
    );
    return { status: "ok" as const, groups: result.rows };
  });
}

/** SELECT with one row per task and group. Null when the field does not form groups. */
async function groupOf(
  client: PoolClient,
  workspaceId: string,
  matching: WorkspaceTasksSql,
  groupBy: WorkspaceTaskGrouping | "due",
  parameter: Parameter,
): Promise<string | null> {
  if (typeof groupBy === "object") {
    const group = await workspaceFieldGroup(
      client,
      workspaceId,
      groupBy.fieldId,
      "t.id",
      parameter,
    );
    return group && `SELECT ${group.key} AS value ${matching.from(group.join)}`;
  }
  switch (groupBy) {
    case "due":
      return `SELECT ${DUE_GROUP_SQL} AS value ${matching.from()}`;
    case "deadline":
      return `SELECT ${DEADLINE_PERIOD_SQL} AS value ${matching.from()}`;
    case "project":
    case "section": {
      const each = matching.from(
        `JOIN task_project tp ON tp.task_id = t.id AND ${matching.placed()}`,
        true,
      );
      return groupBy === "project"
        ? `SELECT tp.project_id AS value ${each}`
        : // Without a section in two projects, but one task.
          `SELECT DISTINCT t.id, tp.section_id AS value ${each}`;
    }
    default:
      return `SELECT ${GROUP_SQL[groupBy]} AS value ${matching.from()}`;
  }
}
