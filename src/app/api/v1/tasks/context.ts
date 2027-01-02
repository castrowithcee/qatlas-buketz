import type { Actor } from "@/lib/auth/actor";
import { getTaskContext, TASK_CONTEXT_FIELDS } from "@/lib/tasks/context";

const isContext = (field: string) =>
  (TASK_CONTEXT_FIELDS as readonly string[]).includes(field);

/** A task with the fields that fields names beside those of the task itself. load gets the other ones. */
export async function withContext(
  actor: Actor,
  requested: string[],
  load: (fields: string[]) => Promise<{ id?: string } | null>,
): Promise<object | null> {
  const context = requested.filter(isContext);
  if (context.length === 0) return load(requested);
  const own = requested.filter((field) => !isContext(field));
  // The id says which task was read, also when it was not asked for.
  const task = await load(own.includes("id") ? own : [...own, "id"]);
  if (!task) return null;
  const { id, ...rest } = task;
  return {
    ...(own.includes("id") && { id }),
    ...rest,
    ...(await getTaskContext(actor, id!, context)),
  };
}
