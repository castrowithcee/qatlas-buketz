import { createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { getTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import { readAuthSecret } from "@/lib/auth/config";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { lockDependencies } from "./dependencies";
import { selectEnd, type End } from "./end";
import { lockHierarchy } from "./hierarchy";
import { recordHistories } from "./history";
import {
  assignments,
  checkContent,
  selectTasks,
  type InvalidTask,
  type Task,
} from "./index";
import { recordTasks } from "./record";
import type { TaskDate } from "./rules";
import {
  SCHEDULE_MAX_TASKS,
  findOverlaps,
  reschedule,
  type ScheduleConflict,
  type ScheduleDates,
  type ScheduleLink,
  type ScheduleRule,
} from "./schedule";
import { expectAll, lockTasks } from "./subtree";

/**
 * Moves a task in time together with those that wait for it, by the rules of schedule.ts. One
 * transaction changes all of it or nothing. Every changed task needs project.edit and counts as
 * changed like with changeTask.
 */

export type RescheduledTask = ScheduleDates & {
  id: string;
  version: number;
  former: ScheduleDates;
};
export type ScheduleOutcome = {
  /** Every task with other dates, the named one first. */
  tasks: RescheduledTask[];
  /** How many of them are not the named one. */
  movedAlong: number;
  /** What remains between these tasks and those they wait for or that wait for them. */
  conflicts: ScheduleConflict[];
  /**
   * How many waiting tasks the actor does not see and the rule therefore left where they are: the sum of
   * hiddenDependencies.blocks, which tells neither whether one is done nor whether it is counted twice.
   */
  hiddenNotMoved: number;
};
/** The dates to go back to, and the versions that must not have changed until then. */
export type ScheduleRevert = {
  tasks: (ScheduleDates & { id: string; version: number })[];
  /** Shows that these are the dates an operation of this account replaced. */
  proof: string;
};
/** Passed to rescheduleTask as it is, this restores the former dates. */
export type ScheduleUndo = { version: number; revert: ScheduleRevert };

export type ScheduleInput = {
  planned?: TaskDate | null;
  deadline?: TaskDate | null;
  /** Default none. */
  rule?: ScheduleRule;
  /** Default false. */
  skipWeekends?: boolean;
};
type Refusal =
  | InvalidTask
  | { status: "not_found" | "forbidden" }
  /** More than SCHEDULE_MAX_TASKS would have to be looked at. */
  | { status: "too_many_tasks" };

export type SchedulePreview =
  { status: "ok"; schedule: ScheduleOutcome } | Refusal;
export type RescheduleResult =
  | {
      status: "ok";
      /** undo is null when nothing changed. */
      schedule: ScheduleOutcome & { undo: ScheduleUndo | null };
    }
  | Refusal
  | VersionConflict
  | {
      status:
        /** revert is not what an operation of this account answered for this task. */
        | "unknown_revert"
        /** One of the tasks was changed since, or the actor does not see it any more. */
        | "outdated_revert"
        /** The actor may not edit one of the other tasks any more. */
        | "revert_forbidden";
    };

type Change = { id: string; before: ScheduleDates; after: ScheduleDates };
type Row = Pick<
  Task,
  "id" | "version" | "planned" | "deadline" | "milestone" | "statusCategory"
>;

const selectRows = async (client: PoolClient, ids: string[]) =>
  (await selectTasks(client, ids, [
    "id",
    "version",
    "planned",
    "deadline",
    "milestone",
    "statusCategory",
  ])) as Row[];

/**
 * The tasks that a rule may move, as reschedule finds them. At most one more than are allowed. OFFSET 0 keeps
 * the planner from asking for the rights to every open task again at each step of the chain.
 */
async function selectFollowers(
  client: PoolClient,
  taskId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE chain (id) AS (
       SELECT t.id FROM task t JOIN task_status s ON s.id = t.status_id
        WHERE t.id = $1 AND s.category = 'open'
       UNION
       SELECT t.id FROM chain c
        CROSS JOIN LATERAL (
          SELECT d.task_id FROM task_dependency d WHERE d.blocker_id = c.id OFFSET 0) d
        CROSS JOIN LATERAL (
          SELECT t.id FROM task t JOIN task_status s ON s.id = t.status_id
           WHERE t.id = d.task_id AND s.category = 'open'
             AND (t.deadline_date IS NOT NULL OR t.deadline_at IS NOT NULL)
             AND app.has_task_permission(t.id, 'project.edit') OFFSET 0) t
     )
     SELECT id FROM chain WHERE id <> $1 LIMIT $2`,
    [taskId, SCHEDULE_MAX_TASKS + 1],
  );
  return rows.map(({ id }) => id);
}

/** Locks the task with its followers, which can change until the locks are held. */
async function lockFollowers(
  client: PoolClient,
  taskId: string,
): Promise<string[]> {
  for (;;) {
    const found = await selectFollowers(client, taskId);
    if (found.length > SCHEDULE_MAX_TASKS) return found;
    await client.query("SAVEPOINT followers");
    await lockTasks(client, [taskId, ...found]);
    const locked = new Set(found);
    const current = await selectFollowers(client, taskId);
    if (current.every((id) => locked.has(id))) {
      await client.query("RELEASE SAVEPOINT followers");
      return current;
    }
    await client.query("ROLLBACK TO SAVEPOINT followers");
  }
}

/** What these tasks wait for and what waits for them, as far as the actor sees it. */
async function selectLinks(
  client: PoolClient,
  ids: string[],
): Promise<ScheduleLink[]> {
  const { rows } = await client.query<ScheduleLink>(
    `SELECT task_id AS "taskId", blocker_id AS "blockerId"
       FROM task_dependency WHERE blocker_id = ANY ($1::uuid[])
     UNION
     SELECT task_id, blocker_id FROM task_dependency WHERE task_id = ANY ($1::uuid[])`,
    [ids],
  );
  return rows;
}

/** These tasks with their neighbours, for the rules in schedule.ts. */
async function selectSchedule(client: PoolClient, ids: string[]) {
  const links = await selectLinks(client, ids);
  const known = new Set(ids);
  const rows = await selectRows(client, [
    ...new Set([
      ...ids,
      ...links.flatMap(({ taskId, blockerId }) => [taskId, blockerId]),
    ]),
  ]);
  return {
    links,
    versions: new Map(rows.map(({ id, version }) => [id, version])),
    tasks: rows.map(({ statusCategory, ...row }) => ({
      ...row,
      open: statusCategory === "open",
      // What could be moved and is no follower is what the actor may not edit.
      editable: known.has(row.id),
    })),
  };
}

async function countHiddenFollowers(
  client: PoolClient,
  ids: string[],
): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    `SELECT COALESCE(sum(app.count_hidden_dependencies(id, false)), 0)::integer AS count
       FROM unnest($1::uuid[]) AS id`,
    [ids],
  );
  return rows[0]!.count;
}

/** Writes the dates of tasks that are locked, and returns their new versions. */
async function writeDates(
  client: PoolClient,
  workspaceId: string,
  changes: Change[],
): Promise<Map<string, number>> {
  const ids = changes.map(({ id }) => id);
  const updated = await client.query<{ id: string; version: number }>(
    `UPDATE task t
        SET planned_date = c.planned_date, planned_at = c.planned_at,
            planned_time_zone = c.planned_time_zone, deadline_date = c.deadline_date,
            deadline_at = c.deadline_at, deadline_time_zone = c.deadline_time_zone
       FROM jsonb_to_recordset($1::jsonb) AS c (id uuid,
              planned_date date, planned_at timestamptz, planned_time_zone text,
              deadline_date date, deadline_at timestamptz, deadline_time_zone text)
      WHERE t.id = c.id RETURNING t.id, t.version`,
    [
      JSON.stringify(
        changes.map(({ id, after }) => ({
          id,
          ...Object.fromEntries(assignments(after)),
        })),
      ),
    ],
  );
  expectAll(updated, ids);
  await recordHistories(
    client,
    workspaceId,
    changes.flatMap(({ id, before, after }) =>
      (["planned", "deadline"] as const).flatMap((field) =>
        JSON.stringify(before[field]) === JSON.stringify(after[field])
          ? []
          : [
              {
                taskId: id,
                field,
                oldValue: before[field],
                newValue: after[field],
              },
            ],
      ),
    ),
  );
  return new Map(updated.rows.map(({ id, version }) => [id, version]));
}

const describeTasks = (
  changes: Change[],
  versions: Map<string, number>,
): RescheduledTask[] =>
  changes.map(({ id, before, after }) => ({
    id,
    version: versions.get(id)!,
    ...after,
    former: before,
  }));

function proofOf(
  actor: Actor,
  taskId: string,
  tasks: ScheduleRevert["tasks"],
): string {
  const plain = (value: TaskDate | null) =>
    value && ("date" in value ? value.date : [value.at, value.timeZone]);
  return createHmac("sha256", readAuthSecret())
    .update(
      `task-schedule:${JSON.stringify([
        actor.accountId.toLowerCase(),
        taskId,
        tasks.map(({ id, version, planned, deadline }) => [
          id,
          version,
          plain(planned),
          plain(deadline),
        ]),
      ])}`,
    )
    .digest("base64url");
}

function undoOf(
  actor: Actor,
  taskId: string,
  tasks: RescheduledTask[],
): ScheduleUndo | null {
  const named = tasks.find(({ id }) => id === taskId);
  if (!named) return null;
  const former = tasks.map(({ id, version, former }) => ({
    id,
    version,
    ...former,
  }));
  return {
    version: named.version,
    revert: { tasks: former, proof: proofOf(actor, taskId, former) },
  };
}

/**
 * What moving the task would do. Without a version nothing is locked or written, and versions are the
 * current ones.
 */
async function applyRule(
  client: PoolClient,
  task: End,
  input: ScheduleInput,
  timeZone: string,
  version?: number,
): Promise<
  { status: "ok"; schedule: ScheduleOutcome } | Refusal | VersionConflict
> {
  const dates = checkContent({
    planned: input.planned,
    deadline: input.deadline,
  });
  if ("status" in dates) return dates;
  const rule = input.rule ?? "none";
  let followers: string[] = [];
  if (rule !== "none") {
    followers = await (version === undefined
      ? selectFollowers(client, task.id)
      : lockFollowers(client, task.id));
  }
  if (followers.length > SCHEDULE_MAX_TASKS) {
    return { status: "too_many_tasks" };
  }
  if (version !== undefined) {
    const conflict = await lockVersion(client, "task", task.id, version);
    if (conflict) return conflict;
  }
  const { tasks, links, versions } = await selectSchedule(client, [
    task.id,
    ...followers,
  ]);
  const plan = reschedule(task.id, dates, tasks, links, {
    rule,
    skipWeekends: input.skipWeekends ?? false,
    timeZone,
  });
  if (plan.status !== "ok") return plan;
  const { changes, conflicts, followed } = plan;
  const hiddenNotMoved = await countHiddenFollowers(client, followed);
  const written =
    version === undefined || changes.length === 0
      ? versions
      : await writeDates(client, task.workspaceId, changes);
  return {
    status: "ok",
    schedule: {
      tasks: describeTasks(changes, written),
      movedAlong: changes.filter(({ id }) => id !== task.id).length,
      conflicts,
      hiddenNotMoved,
    },
  };
}

/** Puts every task of an earlier operation back, or none when one of them is not as it left it. */
async function applyRevert(
  client: PoolClient,
  task: End,
  { tasks: former }: ScheduleRevert,
  timeZone: string,
  version: number,
): Promise<
  | { status: "ok"; schedule: ScheduleOutcome }
  | Exclude<RescheduleResult, { status: "ok" }>
> {
  const ids = former.map(({ id }) => id);
  const found = await client.query<{ editable: boolean }>(
    `SELECT app.has_task_permission(id, 'project.edit') AS editable
       FROM task WHERE id = ANY ($1::uuid[])`,
    [ids],
  );
  if (found.rows.length !== ids.length) return { status: "outdated_revert" };
  if (!found.rows.every(({ editable }) => editable)) {
    return { status: "revert_forbidden" };
  }
  await lockTasks(client, ids);
  const conflict = await lockVersion(client, "task", task.id, version);
  if (conflict) return conflict;
  const { tasks, links, versions } = await selectSchedule(client, ids);
  if (former.some(({ id, version: left }) => versions.get(id) !== left)) {
    return { status: "outdated_revert" };
  }
  const current = new Map(tasks.map((row) => [row.id, row]));
  const changes = former.map(({ id, planned, deadline }) => {
    const row = current.get(id)!;
    const change = {
      id,
      before: { planned: row.planned, deadline: row.deadline },
      after: { planned, deadline },
    };
    current.set(id, { ...row, planned, deadline });
    return change;
  });
  const written = await writeDates(client, task.workspaceId, changes);
  return {
    status: "ok",
    schedule: {
      tasks: describeTasks(changes, written),
      movedAlong: changes.length - 1,
      conflicts: findOverlaps([...current.values()], links, timeZone).map(
        (link) => ({ ...link, reason: "overlap" }),
      ),
      hiddenNotMoved: 0,
    },
  };
}

/** What rescheduleTask would answer, for the same permissions. Changes nothing. */
export async function previewReschedule(
  actor: Actor,
  taskId: string,
  input: ScheduleInput,
): Promise<SchedulePreview> {
  const timeZone = await getTimeZone(actor);
  return withActingAccount(actor, async (client) => {
    const task = await selectEnd(client, taskId);
    if (!task) return { status: "not_found" as const };
    if (!task.editable) return { status: "forbidden" as const };
    // Without a version there is nothing that could conflict with it.
    return (await applyRule(client, task, input, timeZone)) as SchedulePreview;
  });
}

/**
 * Gives the task other dates and moves along what the rule says, or with revert takes such an
 * operation back. What is not named stays as it is.
 */
export async function rescheduleTask(
  actor: Actor,
  taskId: string,
  input: ScheduleInput & {
    version: number;
    /** Replaces all else but the version. */
    revert?: ScheduleRevert;
  },
): Promise<RescheduleResult> {
  // Before the transaction, which must not wait for a second connection.
  const timeZone = await getTimeZone(actor);
  return withActingAccount(actor, async (client) => {
    const before = await selectEnd(client, taskId);
    if (!before) return { status: "not_found" as const };
    if (!before.editable) return { status: "forbidden" as const };
    if (input.revert) {
      const given = Buffer.from(input.revert.proof);
      const expected = Buffer.from(
        proofOf(actor, before.id, input.revert.tasks),
      );
      if (
        given.length !== expected.length ||
        !timingSafeEqual(given, expected)
      ) {
        return { status: "unknown_revert" as const };
      }
    }
    if (input.revert || (input.rule ?? "none") !== "none") {
      // The first keeps the tasks from being deleted or leaving a project, the second their order.
      await lockHierarchy(client, before.workspaceId);
      await lockDependencies(client, before.workspaceId);
    }
    const task = await selectEnd(client, taskId);
    if (!task) return { status: "not_found" as const };
    if (!task.editable) return { status: "forbidden" as const };
    const result = input.revert
      ? await applyRevert(client, task, input.revert, timeZone, input.version)
      : await applyRule(client, task, input, timeZone, input.version);
    if (result.status !== "ok") return result;
    const { tasks } = result.schedule;
    // Last: nothing may wait for a lock afterwards.
    if (tasks.length > 0) {
      await recordTasks(
        client,
        tasks.map(({ id }) => id),
      );
    }
    return {
      status: "ok" as const,
      schedule: { ...result.schedule, undo: undoOf(actor, task.id, tasks) },
    };
  });
}
