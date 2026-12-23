import { isBlank, type Difference, type UnmappedValue } from "./compare";
import type { ComparedItem } from "./comparison";
import type { LinkError } from "./links";
import type { ReconciledOutcome } from "./rules";

/** What a reconciliation makes of a task and its comparison. Without database access. */

export type Reconciled = {
  outcome: ReconciledOutcome;
  /** Null for one that is missing. */
  taskId: string | null;
  changes: Difference[];
  unmapped: UnmappedValue[];
  missingReferences: Pick<LinkError, "field" | "references">[];
  /** Ids in the source. */
  missingComments: string[];
};

/** What the task in Buketz still lacks. Why a link was refused is told by the execution. */
export function reconcile(
  item: Pick<
    ComparedItem,
    "taskId" | "task" | "changes" | "unmapped" | "errors" | "newComments"
  >,
): Reconciled {
  const { taskId, task, unmapped } = item;
  const rest = task
    ? {
        changes: item.changes,
        missingReferences: item.errors.flatMap(({ code, field, references }) =>
          code === "missing_reference" ? { field, references } : [],
        ),
        missingComments: item.newComments,
      }
    : { changes: [], missingReferences: [], missingComments: [] };
  const lacks = [unmapped, ...Object.values(rest)].some((l) => l.length > 0);
  const outcome = !task
    ? taskId
      ? "trashed"
      : "missing"
    : lacks
      ? "different"
      : "complete";
  return { outcome, taskId, unmapped, ...rest };
}

const COUNTED = ["subtasks", "dependencies", "fieldValues"] as const;
type Counts = Record<(typeof COUNTED)[number], number>;
export type Both = { source: number; buketz: number };
/** In Buketz only what the actor sees, and nothing in the trash. */
export type Reconciliation = Record<(typeof COUNTED)[number], Both> & {
  tasks: Both & { different: number; missing: number; trashed: number };
  comments: Both & { deleted: number };
  unmapped: number;
  /** Tasks of earlier imports from the same source that the upload does not name. */
  absentTasks: { tasks: number; trashed: number };
};

export const nothingCounted = (): Reconciliation => ({
  tasks: { source: 0, buketz: 0, different: 0, missing: 0, trashed: 0 },
  subtasks: { source: 0, buketz: 0 },
  dependencies: { source: 0, buketz: 0 },
  fieldValues: { source: 0, buketz: 0 },
  comments: { source: 0, buketz: 0, deleted: 0 },
  unmapped: 0,
  absentTasks: { tasks: 0, trashed: 0 },
});

const FIELD = "customFields.";

/**
 * Adds a task as it was uploaded and as it was read from Buketz. There only counts what the source
 * says something about, so that both are the same once nothing differs.
 */
export function countItem(
  total: Reconciliation,
  { data, task, values }: Pick<ComparedItem, "data" | "task" | "values">,
  { outcome, unmapped }: Pick<Reconciled, "outcome" | "unmapped">,
): void {
  const source: Counts = {
    subtasks: data.parent ? 1 : 0,
    dependencies: new Set(data.blockedBy).size,
    fieldValues: (data.customFields ?? []).filter(
      ({ value }) => !isBlank(value),
    ).length,
  };
  const buketz: Counts = {
    subtasks: data.parent !== undefined && task?.parent ? 1 : 0,
    dependencies: (data.blockedBy && task?.blockedBy.length) || 0,
    fieldValues: [...values.keys()].filter(
      (key) =>
        key.startsWith(FIELD) &&
        (task?.customFields[key.slice(FIELD.length)] ?? null) !== null,
    ).length,
  };
  for (const name of COUNTED) {
    total[name].source += source[name];
    total[name].buketz += buketz[name];
  }
  total.tasks.source += 1;
  if (task) total.tasks.buketz += 1;
  if (outcome !== "complete") total.tasks[outcome] += 1;
  total.comments.source += data.comments?.length ?? 0;
  total.unmapped += unmapped.length;
}
