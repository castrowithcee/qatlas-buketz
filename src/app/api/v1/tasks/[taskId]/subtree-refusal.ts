import { ApiError, errors } from "@/lib/api/errors";
import type { DependentTask, SubtreeRefusal } from "@/lib/tasks";
import { SUBTREE_MAX_TASKS } from "@/lib/tasks/rules";

const NAMED = 10;

/** Names tasks below for a message, and of those the account does not see only the number. */
export function nameSubtasks(tasks: DependentTask[], hidden = 0): string {
  const parts = tasks
    .slice(0, NAMED)
    .map(({ id, title }) => `"${title}" (${id})`);
  if (tasks.length > NAMED) parts.push(`${tasks.length - NAMED} more`);
  if (hidden > 0) parts.push(`${hidden} that the account does not see`);
  return parts.join(", ");
}

/** next: what to do instead when the permission is missing for a task below. */
export function refuseSubtree(refusal: SubtreeRefusal, next: string): never {
  if (refusal.status === "too_many_subtasks") {
    throw errors.conflict(
      `There are more than ${SUBTREE_MAX_TASKS} tasks below this one, too many for one request.`,
      undefined,
      "Do it for tasks further down first.",
    );
  }
  throw new ApiError({
    status: 403,
    code: "forbidden",
    message: `Nothing was changed. The account lacks the permission for tasks below this one: ${nameSubtasks(refusal.tasks, refusal.hidden)}.`,
    next,
  });
}
