import type {
  ChangeDependencyResult,
  ChangeTaskResult,
  IncompleteTask,
  InvalidTask,
  SetParentResult,
  TaskChange,
} from "@/lib/tasks";
import type { Difference } from "./compare";
import type { Reference } from "./links";
import type { Problem, ProblemCode } from "./rules";

/**
 * What the execution makes of a preview, and how it tells what it left out. Without database
 * access.
 */

export type Step = "task" | "links" | "comments" | "done";
export type LinkChanges = {
  /** Id in the source, null for none. Not set when it stays. */
  parent?: string | null;
  /** Ids in the source of what the task waits for from now on. */
  added: string[];
  /** What it no longer waits for. */
  removed: Reference[];
};

/** Per transaction. It holds locks of the whole workspace, so that others have to wait for it. */
export const PART = 25;

/**
 * What the next transaction does of the open tasks, which come in their order. One that is
 * overwritten gets a transaction of its own: whoever waits for a lock on a task that others know
 * must not hold one on another.
 */
export function nextPart<S extends string>(
  open: readonly { number: number; step: S; overwrite: boolean }[],
): { step: S; numbers: number[] } | null {
  const first = open[0];
  if (!first) return null;
  const { step } = first;
  const alone = (item: { overwrite: boolean }) =>
    item.overwrite && step !== "comments";
  const end = alone(first)
    ? 1
    : open.findIndex((item) => item.step !== step || alone(item));
  const part = end === -1 ? open : open.slice(0, end);
  return { step, numbers: part.map(({ number }) => number) };
}

export const problem = (
  code: ProblemCode,
  field: string | null = null,
  references: string[] = [],
  message: string | null = null,
): Problem => ({ code, field, message, references });

/** The values that a preview tells, without what connects the task to others. */
export function taskOf(changes: readonly Difference[]): TaskChange {
  const task: Record<string, unknown> = {};
  const customFields: Record<string, unknown> = {};
  for (const { field, newValue } of changes) {
    if (field === "parent" || field === "blockedBy") continue;
    const [name, id] = field.split(".");
    if (id === undefined) task[field] = newValue;
    else if (name === "customFields") customFields[id] = newValue;
  }
  return { ...task, customFields };
}

/** What changes in how the task is connected to others. */
export function linksOf(changes: readonly Difference[]): LinkChanges {
  const change = (field: string) => changes.find((c) => c.field === field);
  const parent = change("parent");
  const blockers = change("blockedBy");
  const before = (blockers?.oldValue ?? []) as Reference[];
  const after = (blockers?.newValue ?? []) as Reference[];
  const without = (list: Reference[], other: Reference[]) =>
    list.filter(
      ({ taskId }) =>
        taskId === null || !other.some((entry) => entry.taskId === taskId),
    );
  return {
    ...(parent && {
      parent: (parent.newValue as Reference | null)?.originId ?? null,
    }),
    added: without(after, before).flatMap(({ originId }) => originId ?? []),
    removed: without(before, after),
  };
}

/** What follows once the values of the task are written. */
export function nextStep(
  { parent, added }: Pick<LinkChanges, "parent" | "added">,
  hasComments: boolean,
): Step {
  if (parent !== undefined || added.length > 0) return "links";
  return hasComments ? "comments" : "done";
}

/** Why a task was not created or overwritten. The messages repeat nothing of the source. */
export function refusalProblems(
  refusal:
    | InvalidTask
    | IncompleteTask
    | Exclude<ChangeTaskResult, { status: "changed" }>,
): Problem[] {
  switch (refusal.status) {
    case "invalid":
      return [problem("invalid_value", refusal.field, [], refusal.message)];
    case "incomplete":
      return refusal.missing.map(({ id }) =>
        problem(
          "incomplete",
          `customFields.${id}`,
          [],
          "A project of the task requires a value of this field for its status.",
        ),
      );
    default:
      return [problem(LINK_PROBLEM[refusal.status]!)];
  }
}

/** What the refusal of a parent or a dependency means, null for none. */
export const LINK_PROBLEM: Record<
  (SetParentResult | ChangeDependencyResult)["status"],
  ProblemCode | null
> = {
  ok: null,
  changed: null,
  version_conflict: "conflict",
  cycle: "cycle",
  // Both were there a moment ago.
  not_found: "trashed",
  parent_not_found: "trashed",
  blocker_not_found: "trashed",
  forbidden: "forbidden",
  parent_forbidden: "forbidden",
  other_workspace: "missing_reference",
};
