import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { Parameter } from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import {
  filteredTasksSql,
  workspaceTasksSql,
  type TaskFilter,
  type WorkspaceTaskFilter,
} from "./filter";
import {
  projectOrder,
  selectTasks,
  type InvalidTask,
  type Task,
  type TaskField,
} from "./index";
import { describeMissing } from "./requirements";
import type { TaskOrder } from "./rules";
import { openWorkspace, workspaceOrder } from "./workspace";

/** The tasks of a project, or of all projects of a workspace, by the day of their deadline. */

export type CalendarPlace = { projectId: string } | { workspaceId: string };

export type CalendarQuery = {
  filter: TaskFilter & Pick<WorkspaceTaskFilter, "project" | "due">;
  /** Within a day. */
  sort: TaskOrder;
  descending: boolean;
  /** The first and the last day. */
  from: string;
  to: string;
  /** Whose days they are; a deadline with a time falls on one of them. */
  timeZone: string;
  /** How many tasks are read of each day. */
  perDay: number;
  /** One day of which more are read. */
  chosen?: { day: string; limit: number };
  /** The same for the tasks without a deadline; 0 leaves them out. */
  undated: number;
  fields: readonly TaskField[];
};

export type CalendarDay = {
  /** Null for the tasks without a deadline. */
  day: string | null;
  /** Of all its tasks, also of those that were not read. */
  count: number;
  tasks: Partial<Task>[];
};

export type ListCalendarResult =
  { status: "ok"; days: CalendarDay[] } | { status: "not_found" } | InvalidTask;

/** FROM and WHERE of the matching tasks and the key of their order. */
async function matchingTasks(
  client: PoolClient,
  actor: Actor,
  place: CalendarPlace,
  { filter, sort, descending }: CalendarQuery,
  parameter: Parameter,
): Promise<
  | InvalidTask
  | { status: "not_found" }
  | { status: "ok"; from: string; key: string }
> {
  const invalidSort: InvalidTask = {
    status: "invalid",
    field: "sort",
    message: "Not a field of these tasks.",
  };
  if ("projectId" in place) {
    const { projectId } = place;
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return { status: "not_found" };
    }
    const found = await filteredTasksSql(client, projectId, filter, parameter);
    if (found.status === "invalid") return found;
    const order = await projectOrder(
      client,
      projectId,
      sort,
      descending,
      parameter,
    );
    return order
      ? { status: "ok", from: found.from, key: order.key }
      : invalidSort;
  }
  const { workspaceId } = place;
  if (!(await openWorkspace(client, workspaceId))) {
    return { status: "not_found" };
  }
  const found = await workspaceTasksSql(
    client,
    actor,
    workspaceId,
    filter,
    parameter,
  );
  if (found.status === "invalid") return found;
  const order = await workspaceOrder(
    client,
    workspaceId,
    found,
    sort,
    descending,
    parameter,
  );
  return order
    ? {
        status: "ok",
        from: found.from(order.join, order.joinsPlaced),
        key: order.key,
      }
    : invalidSort;
}

/** Only days with tasks, in their order, and last the tasks without a deadline. */
export function listCalendar(
  actor: Actor,
  place: CalendarPlace,
  query: CalendarQuery,
): Promise<ListCalendarResult> {
  return withActingAccount(actor, async (client) => {
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await matchingTasks(
      client,
      actor,
      place,
      query,
      parameter,
    );
    if (matching.status !== "ok") return matching;

    const { chosen, undated } = query;
    const direction = query.descending ? "DESC" : "ASC";
    const { rows } = await client.query<{
      id: string;
      day: string | null;
      count: number;
    }>(
      `SELECT r.id, to_char(r.day, 'YYYY-MM-DD') AS day, r.count
         FROM (SELECT m.id, m.day,
                      (count(*) OVER (PARTITION BY m.day))::integer AS count,
                      row_number() OVER (PARTITION BY m.day
                        ORDER BY m.key ${direction} NULLS LAST, m.id ${direction}) AS place
                 FROM (SELECT t.id, ${matching.key} AS key,
                              COALESCE(t.deadline_date,
                                (t.deadline_at AT TIME ZONE ${parameter(query.timeZone)}::text)::date) AS day
                         ${matching.from}) m
                WHERE m.day BETWEEN ${parameter(query.from)}::date AND ${parameter(query.to)}::date
                      ${undated > 0 ? "OR m.day IS NULL" : ""}) r
        WHERE r.place <= CASE
                ${undated > 0 ? `WHEN r.day IS NULL THEN ${parameter(undated)}::integer` : ""}
                WHEN r.day = ${parameter(chosen?.day ?? null)}::date THEN ${parameter(chosen?.limit ?? null)}::integer
                ELSE ${parameter(query.perDay)}::integer END
        ORDER BY r.day NULLS LAST, r.place`,
      values,
    );
    const tasks = new Map(
      (
        await selectTasks(
          client,
          rows.map(({ id }) => id),
          [...new Set<TaskField>(["id", ...query.fields])],
        )
      ).map((task) => [task.id!, task]),
    );
    const days: CalendarDay[] = [];
    for (const { id, day, count } of rows) {
      if (days.length === 0 || days.at(-1)!.day !== day) {
        days.push({ day, count, tasks: [] });
      }
      // One that was deleted between the two statements is gone.
      const task = tasks.get(id);
      if (task) days.at(-1)!.tasks.push(task);
    }
    await describeMissing(
      client,
      [...tasks].map(([id, task]) => ({ id, task })),
    );
    return { status: "ok" as const, days };
  });
}
