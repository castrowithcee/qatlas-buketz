import type { PoolClient } from "pg";
import {
  describeRequired,
  unmetRequirements,
  type FieldValues,
  type RequiredField,
  type Requirement,
} from "@/lib/fields";
import type { Task } from "./index";

/**
 * What a task still lacks to get done. Computed when it is read, so it follows every change of a
 * value, a requirement and the projects of the task at once.
 */
export type TaskRequirements = {
  /** Whether a required field is empty, whatever the status is. */
  incomplete: boolean;
  missingFields: RequiredField[];
};

const MISSING = "FROM app.required_task_fields(ARRAY[t.id]) q WHERE q.missing";

/** SQL for the task t. missingFields holds only ids until describeMissing has completed it. */
export const REQUIREMENT_SQL: Record<keyof TaskRequirements, string> = {
  incomplete: `EXISTS (SELECT 1 ${MISSING})`,
  missingFields: `(SELECT COALESCE(json_agg(json_build_object(
                     'fieldId', q.field_id, 'projectId', q.project_id)), '[]'::json) ${MISSING})`,
};

/** Completes missingFields of tasks that were just read, where it was asked for. */
export async function describeMissing(
  client: PoolClient,
  tasks: { id: string; task: Partial<Task> }[],
): Promise<void> {
  const open = tasks.filter(({ task }) => task.missingFields?.length);
  const described = await describeRequired(
    client,
    open.map(({ id }) => id),
    open.map(({ task }) => task.missingFields as unknown as Requirement[]),
  );
  open.forEach(({ task }, index) => {
    task.missingFields = described[index];
  });
}

export type IncompleteTask = { status: "incomplete"; missing: RequiredField[] };

/** Why a task with these values may not take the status, which it does not have yet. */
export async function refuseDone(
  client: PoolClient,
  statusId: string,
  of: Parameters<typeof unmetRequirements>[1],
  values: FieldValues,
): Promise<IncompleteTask | null> {
  const status = await client.query<{ done: boolean }>(
    "SELECT category = 'done' AS done FROM task_status WHERE id = $1",
    [statusId],
  );
  if (!status.rows[0]!.done) return null;
  const missing = await unmetRequirements(client, of, values);
  return missing.length > 0 ? { status: "incomplete", missing } : null;
}
