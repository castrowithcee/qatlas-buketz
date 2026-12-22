import type {
  ChangeDependencyResult,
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
/** Ids in the source. */
export type NewLinks = { parent: string | null; blockedBy: string[] };

export const problem = (
  code: ProblemCode,
  field: string | null = null,
  references: string[] = [],
  message: string | null = null,
): Problem => ({ code, field, message, references });

/** The new task that a preview tells, without what connects it to others. */
export function taskOf(
  changes: readonly Difference[],
): TaskChange & { title: string } {
  const task: Record<string, unknown> = {};
  const customFields: Record<string, unknown> = {};
  for (const { field, newValue } of changes) {
    if (field === "parent" || field === "blockedBy") continue;
    const [name, id] = field.split(".");
    if (id === undefined) task[field] = newValue;
    else if (name === "customFields") customFields[id] = newValue;
  }
  return { ...task, customFields } as TaskChange & { title: string };
}

/** What connects the new task to others. The source names all of them. */
export function linksOf(changes: readonly Difference[]): NewLinks {
  const named = (field: string) =>
    [changes.find((change) => change.field === field)?.newValue ?? []]
      .flat()
      .flatMap((reference) => (reference as Reference).originId ?? []);
  return { parent: named("parent")[0] ?? null, blockedBy: named("blockedBy") };
}

/** What follows once the task is created. */
export function nextStep(
  { parent, blockedBy }: NewLinks,
  hasComments: boolean,
): Step {
  if (parent !== null || blockedBy.length > 0) return "links";
  return hasComments ? "comments" : "done";
}

/** Why a task could not be created. The messages repeat nothing of the source. */
export const refusalProblems = (
  refusal: InvalidTask | IncompleteTask,
): Problem[] =>
  refusal.status === "invalid"
    ? [problem("invalid_value", refusal.field, [], refusal.message)]
    : refusal.missing.map(({ id }) =>
        problem(
          "incomplete",
          `customFields.${id}`,
          [],
          "The project requires a value of this field for the status of the task.",
        ),
      );

/** What the refusal of a parent or a dependency means, null for none. */
export const LINK_PROBLEM: Record<
  Exclude<
    (SetParentResult | ChangeDependencyResult)["status"],
    "version_conflict"
  >,
  ProblemCode | null
> = {
  ok: null,
  changed: null,
  cycle: "cycle",
  // Both were there a moment ago.
  not_found: "trashed",
  parent_not_found: "trashed",
  blocker_not_found: "trashed",
  forbidden: "forbidden",
  parent_forbidden: "forbidden",
  other_workspace: "missing_reference",
};
