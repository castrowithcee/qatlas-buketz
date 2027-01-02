import type { PoolClient } from "pg";
import { selectAllInTaskLists, selectTasks } from "@/lib/tasks";
import { loadTargets, selectMapping } from "./assign";
import {
  addLinks,
  differences,
  mapTask,
  mappingContext,
  type CurrentTask,
  type Difference,
  type UnmappedValue,
} from "./compare";
import type { ImportedTask } from "./format";
import {
  selectKnownTasks,
  selectUnreached,
  whileCurrent,
  type ImportJob,
  type Origin,
} from "./job";
import {
  checkLinks,
  outsideReferences,
  type ExistingLink,
  type LinkError,
  type LinkProperty,
} from "./links";
import { resolveMapping } from "./mapping";

/**
 * How the uploaded tasks compare with those in Qatlas One: before the execution for the preview, and
 * after it for the reconciliation.
 */

/** Tasks per transaction. Each can carry two descriptions of 100,000 characters. */
export const COMPARED = 200;

const CURRENT_FIELDS = [
  "id",
  "version",
  "title",
  "description",
  "descriptionRevision",
  "status",
  "type",
  "priority",
  "milestone",
  "labels",
  "assignee",
  "planned",
  "deadline",
  "customFields",
  "parent",
  "hiddenParent",
  "blockedBy",
] as const satisfies readonly (keyof ComparedTask)[];
export type ComparedTask = CurrentTask & {
  version: number;
  descriptionRevision: number;
};

export type ComparedItem = {
  number: number;
  data: ImportedTask;
  /** Of an earlier import or of this one, also while the task is in the trash. */
  taskId: string | null;
  /** Null for one that is not in Qatlas One or is in the trash. */
  task: ComparedTask | null;
  /** What the source says in the values of Qatlas One. */
  values: ReadonlyMap<string, unknown>;
  /** What differs, for a task that is not in Qatlas One all it would hold. Nothing for the trash. */
  changes: Difference[];
  unmapped: UnmappedValue[];
  errors: LinkError[];
  /** Ids in the source of the comments that no import has added yet. */
  newComments: string[];
};
/** Compares the tasks after the given number, COMPARED at most. */
export type CompareNext = (
  client: PoolClient,
  from: Origin,
  after: number,
) => Promise<ComparedItem[]>;

/** Follows the links of the tasks, also beyond them. */
export async function selectLinks(
  client: PoolClient,
  taskIds: string[],
  field: LinkProperty,
): Promise<ExistingLink[]> {
  const { rows } = await client.query<ExistingLink>(
    "SELECT task, next, hidden FROM app.task_links_from($1::uuid[], $2)",
    [taskIds, field === "blockedBy"],
  );
  return rows;
}

/**
 * What the source says is mapped to the lists of the project of the import, but a task that is there can have those of
 * another one. Without a type of the same name there it keeps its own.
 */
async function fitToTaskLists(
  client: PoolClient,
  items: {
    task: ComparedTask | null;
    mapped: ReturnType<typeof mapTask>;
  }[],
): Promise<void> {
  const named = (values: ReadonlyMap<string, unknown>, field: string) =>
    (values.get(field) as string | null | undefined) ?? null;
  const fitting = await selectAllInTaskLists(
    client,
    items.flatMap(({ task, mapped: { values } }) =>
      task
        ? {
            taskId: task.id,
            status: named(values, "status"),
            type: named(values, "type"),
          }
        : [],
    ),
  );
  for (const { task, mapped } of items) {
    for (const field of ["status", "type"] as const) {
      if (!task || !named(mapped.values, field)) continue;
      const id = fitting.get(task.id)?.[field];
      if (id) mapped.values.set(field, id);
      else mapped.values.delete(field);
    }
  }
}

/** Null when the import no longer waits for this job. */
export async function startComparison(
  job: ImportJob,
  status: Parameters<typeof whileCurrent>[1],
): Promise<CompareNext | null> {
  const { actor, importId } = job;
  const start = await whileCurrent(job, status, async (client, from) => {
    const stored = (await selectMapping(client, importId))!;
    const known = await selectKnownTasks(client, from, [
      ...stored.tasks.map(({ id }) => id),
      ...outsideReferences(stored.tasks),
    ]);
    const taskIds = [...known.values()].map(({ taskId }) => taskId);
    return {
      stored,
      known,
      unreached: await selectUnreached(
        client,
        from,
        stored.tasks.map(({ id }) => id),
      ),
      links: checkLinks(stored.tasks, known, {
        parent: await selectLinks(client, taskIds, "parent"),
        blockedBy: await selectLinks(client, taskIds, "blockedBy"),
      }),
    };
  });
  const targets = start && (await loadTargets(actor, start.stored));
  if (!targets) return null;
  const { stored, known, unreached, links } = start;
  const context = mappingContext(
    resolveMapping(stored.tasks, stored.decisions, targets),
    targets,
  );
  const origins = new Map(
    [...known].map(([originId, { taskId }]) => [taskId, originId]),
  );
  const originOf = (taskId: string) => origins.get(taskId) ?? null;

  return async (client, from, after) => {
    const { rows } = await client.query<{ number: number; data: ImportedTask }>(
      `SELECT number, data FROM task_import_item
        WHERE import_id = $1 AND number > $2 ORDER BY number LIMIT $3`,
      [importId, after, COMPARED],
    );
    const current = new Map(
      (
        (await selectTasks(
          client,
          rows.flatMap(({ data }) => known.get(data.id)?.taskId ?? []),
          CURRENT_FIELDS,
        )) as ComparedTask[]
      ).map((task) => [task.id, task]),
    );
    const comments = await client.query<{ id: string }>(
      `SELECT origin_id AS id FROM task_origin
        WHERE project_id = $1 AND source = $2 AND kind = 'comment'
          AND origin_id = ANY ($3::text[])`,
      [
        from.projectId,
        from.source,
        rows.flatMap(({ data }) => (data.comments ?? []).map(({ id }) => id)),
      ],
    );
    const imported = new Set(comments.rows.map(({ id }) => id));
    const items = rows.map(({ number, data }) => {
      const taskId = known.get(data.id)?.taskId ?? null;
      const task = (taskId && current.get(taskId)) || null;
      return { number, data, taskId, task, mapped: mapTask(data, context) };
    });
    await fitToTaskLists(client, items);
    return items.map(({ number, data, taskId, task, mapped }) => {
      const checked = links.get(data.id);
      // Without a task it came into the trash since the start.
      const compared = checked && (task || !taskId);
      if (compared) addLinks(mapped, checked);
      return {
        number,
        data,
        taskId,
        task: compared ? task : null,
        ...mapped,
        changes: compared ? differences(mapped.values, task, originOf) : [],
        errors: unreached.has(data.id)
          ? [{ code: "forbidden" as const, field: null, references: [] }]
          : compared
            ? checked.errors
            : [],
        newComments: (data.comments ?? []).flatMap(({ id }) =>
          imported.has(id) ? [] : id,
        ),
      };
    });
  };
}
