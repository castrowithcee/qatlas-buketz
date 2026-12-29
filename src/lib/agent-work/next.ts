import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectTaskInstructions,
  type InstructionsSource,
} from "@/lib/instructions";
import {
  ACTING_AGENT_SQL,
  DEADLINE_END_SQL,
  DEPENDENCY_SQL,
  HIERARCHY_SQL,
  IS_BEING_WRITTEN_SQL,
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
  /** "me" for tasks of the acting agent, "none" for those without one. Both when it is left out. */
  agent?: ("me" | "none")[];
};

/**
 * The next task to work on: open, no milestone, not blocked, without open subtasks, not claimed, not
 * being written by somebody in person, not for another agent and editable for the actor. A deleted task is hidden by the
 * policies.
 */
async function selectNext(
  client: PoolClient,
  actor: Actor,
  filter: NextTaskFilter,
): Promise<string | null> {
  // Asked on its own, because the planner needs to know how many places there are: with a few it
  // starts from their tasks, with many it walks along task_next_idx.
  const places = await client.query<{ id: string; agentId: string | null }>(
    `SELECT id, ${ACTING_AGENT_SQL} AS "agentId" FROM app.places_with_permission('project.edit') AS id
      WHERE $1::uuid[] IS NULL OR id = ANY ($1)`,
    [filter.project ?? null],
  );
  if (!places.rows[0]) return null;
  const { agentId } = places.rows[0];
  const takesOwn = filter.agent?.includes("me") ?? true;
  const takesFree = filter.agent?.includes("none") ?? true;
  if (agentId === null && !takesFree) return null;
  const assignees = filter.assignee?.filter((id) => id !== "none");
  // Whether a task is for another agent, blocked, claimed, being written or has open subtasks is asked last and in order,
  // until one is free. The outer query keeps the order of the subquery. An ORDER BY of its own or a
  // join would make the planner sort everything instead of ending early. So would these conditions
  // one by one: it takes each for rare, but a CASE for one that every second task meets.
  const result = await client.query<{ id: string }>(
    `SELECT t.id
       FROM (SELECT t.id, t.agent_id
               FROM task t
              WHERE t.status_id = ANY (ARRAY(
                      SELECT s.id FROM task_status s WHERE s.category = 'open'))
                AND t.deleted_at IS NULL
                AND NOT t.milestone
                AND EXISTS (SELECT 1 FROM task_project tp
                             WHERE tp.task_id = t.id AND tp.project_id = ANY ($1::uuid[])
                               -- One in a personal area may only show it.
                               AND (tp.grants OR app.has_task_permission(t.id, 'project.edit')))
                AND ($2::uuid[] IS NULL OR t.type_id = ANY ($2))
                AND ($3::uuid[] IS NULL OR EXISTS (
                      SELECT 1 FROM task_label tl WHERE tl.task_id = t.id AND tl.label_id = ANY ($3)))
                AND ($4::uuid[] IS NULL OR t.assignee_id = ANY ($4) OR ($5 AND t.assignee_id IS NULL))
                -- Usually few, found by their index. Otherwise all tasks are read when there are none.
                ${takesFree ? "" : "AND t.agent_id = $6"}
              ORDER BY t.priority DESC, ${DEADLINE_END_SQL} ASC NULLS LAST, t.created_at, t.id
             OFFSET 0) t
      WHERE CASE WHEN COALESCE(t.agent_id <> $6, t.agent_id IS NOT NULL OR NOT $7) THEN false
                 WHEN ${DEPENDENCY_SQL.blocked} THEN false
                 WHEN ${HIERARCHY_SQL.openSubtasks} > 0 THEN false
                 WHEN ${IS_CLAIMED_SQL} THEN false
                 ELSE NOT ${IS_BEING_WRITTEN_SQL} END
      LIMIT 1`,
    [
      places.rows.map(({ id }) => id),
      filter.type ?? null,
      filter.label ?? null,
      assignees?.map((id) => (id === "me" ? actor.accountId : id)) ?? null,
      filter.assignee?.includes("none") ?? false,
      takesOwn ? agentId : null,
      takesFree,
    ],
  );
  return result.rows[0]?.id ?? null;
}

export type NextTask = {
  /** Null when there is nothing to do. */
  task: Partial<Task> | null;
  /** Which instructions apply to work on it, see src/lib/instructions. Empty without a task. */
  instructions: InstructionsSource[];
};
const NOTHING: NextTask = { task: null, instructions: [] };

const withInstructions = async (
  client: PoolClient,
  id: string,
  fields: readonly TaskField[],
): Promise<NextTask> => ({
  task: await selectTask(client, id, fields),
  instructions: await selectTaskInstructions(client, id),
});

/** The next task with the named fields. Changes nothing. */
export function getNextTask(
  actor: Actor,
  filter: NextTaskFilter,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<NextTask> {
  return withActingAccount(actor, async (client) => {
    const id = await selectNext(client, actor, filter);
    return id ? withInstructions(client, id, fields) : NOTHING;
  });
}

/** Chooses the next task and claims it in the same transaction. */
export function claimNextTask(
  actor: Actor,
  filter: NextTaskFilter,
  minutes: number,
  fields: readonly TaskField[] = TASK_FIELDS,
): Promise<NextTask> {
  return withActingAccount(actor, async (client) => {
    for (;;) {
      const id = await selectNext(client, actor, filter);
      if (!id) return NOTHING;
      // Refused only when somebody else claimed or changed the task since the choice. The claim
      // waits for their commit, so the next choice sees it.
      const { status } = await addClaim(client, id, minutes);
      if (status === "claimed") return withInstructions(client, id, fields);
    }
  });
}
