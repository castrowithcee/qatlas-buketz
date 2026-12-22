import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  DEADLINE_END_SQL,
  DEPENDENCY_SQL,
  HIERARCHY_SQL,
  IS_CLAIMED_SQL,
  selectTask,
  TASK_FIELDS,
  type Task,
  type TaskField,
} from "@/lib/tasks";
import { addClaim } from "./index";

/** Each filter matches any of its values, several filters all have to match. */
export type NextTaskFilter = {
  project?: string[];
  type?: string[];
  label?: string[];
  /** Account ids, "me" for the acting account, "none" for tasks of nobody. */
  assignee?: string[];
};

/**
 * The next task to work on: open, no milestone, not blocked, without open subtasks, not claimed
 * and editable for the actor. A deleted task is hidden by the policies.
 */
async function selectNext(
  client: PoolClient,
  actor: Actor,
  filter: NextTaskFilter,
): Promise<string | null> {
  const assignees = filter.assignee?.filter((id) => id !== "none");
  const result = await client.query<{ id: string }>(
    `WITH editable AS MATERIALIZED (
       SELECT id FROM project
        WHERE app.has_project_permission(id, 'project.edit')
          AND ($1::uuid[] IS NULL OR id = ANY ($1))
     )
     SELECT t.id
       FROM task t JOIN task_status s ON s.id = t.status_id
      WHERE s.category = 'open'
        AND NOT t.milestone
        AND EXISTS (SELECT 1 FROM task_project tp JOIN editable e ON e.id = tp.project_id
                     WHERE tp.task_id = t.id)
        AND ($2::uuid[] IS NULL OR t.type_id = ANY ($2))
        AND ($3::uuid[] IS NULL OR EXISTS (
              SELECT 1 FROM task_label tl WHERE tl.task_id = t.id AND tl.label_id = ANY ($3)))
        AND ($4::uuid[] IS NULL OR t.assignee_id = ANY ($4) OR ($5 AND t.assignee_id IS NULL))
        AND NOT ${DEPENDENCY_SQL.blocked}
        AND ${HIERARCHY_SQL.openSubtasks} = 0
        AND NOT ${IS_CLAIMED_SQL}
      ORDER BY t.priority DESC, ${DEADLINE_END_SQL} ASC NULLS LAST, t.created_at, t.id
      LIMIT 1`,
    [
      filter.project ?? null,
      filter.type ?? null,
      filter.label ?? null,
      assignees?.map((id) => (id === "me" ? actor.accountId : id)) ?? null,
      filter.assignee?.includes("none") ?? false,
    ],
  );
  return result.rows[0]?.id ?? null;
}

/** The named fields of the next task, null when there is nothing to do. Changes nothing. */
export function getNextTask(
  actor: Actor,
  filter: NextTaskFilter,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<Partial<Task> | null> {
  return withActingAccount(actor, async (client) => {
    const id = await selectNext(client, actor, filter);
    return id ? selectTask(client, id, fields) : null;
  });
}

/** Chooses the next task and claims it in the same transaction. */
export function claimNextTask(
  actor: Actor,
  filter: NextTaskFilter,
  minutes: number,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<Partial<Task> | null> {
  return withActingAccount(actor, async (client) => {
    for (;;) {
      const id = await selectNext(client, actor, filter);
      if (!id) return null;
      // Refused only when somebody else claimed or changed the task since the choice. The claim
      // waits for their commit, so the next choice sees it.
      const { status } = await addClaim(client, id, minutes);
      if (status === "claimed") return selectTask(client, id, fields);
    }
  });
}
