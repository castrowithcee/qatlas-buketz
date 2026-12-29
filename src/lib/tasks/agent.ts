import type { PoolClient } from "pg";

/** The agent that is to do a task. Everybody who sees the task learns its name and whose it is. */
export type TaskAgent = {
  id: string;
  name: string;
  account: { id: string; name: string };
};

/** In a change and in a filter: the agent that acts, which a session has none of. */
export const ACTING_AGENT = "me";

/** SQL for the TaskAgent of the task t, NULL without one. */
export const AGENT_SQL =
  "CASE WHEN t.agent_id IS NOT NULL THEN app.shown_agent(t.agent_id, t.id) END";

/** SQL for the id of the agent that acts, NULL in a session. */
export const ACTING_AGENT_SQL =
  "(SELECT k.agent_id FROM api_token k WHERE k.id = app.acting_token())";

type Refusal = { status: "invalid"; field: string; message: string };
const refuse = (message: string): Refusal => ({
  status: "invalid",
  field: "agent",
  message,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The id to store for a new value of the field, by the rules of app.check_task_agent: only an own agent that may edit in
 * one of the places. A token enters its own agent alone, where there is none, and takes out nobody else.
 */
export async function resolveAgent(
  client: PoolClient,
  wanted: string | null,
  current: string | null,
  placeIds: string[],
): Promise<{ status: "ok"; id: string | null } | Refusal> {
  const { rows } = await client.query<{ acting: string | null }>(
    `SELECT ${ACTING_AGENT_SQL} AS acting`,
  );
  const { acting } = rows[0]!;
  if (wanted === ACTING_AGENT && acting === null) {
    return refuse("Only a request with a token has an agent of its own.");
  }
  const id = wanted === ACTING_AGENT ? acting : (wanted?.toLowerCase() ?? null);
  if (id === current) return { status: "ok", id };
  if (acting !== null && current !== null && current !== acting) {
    return refuse("Only a person may replace or remove another agent.");
  }
  if (id === null) return { status: "ok", id };
  const known = UUID.test(id)
    ? await client.query(
        "SELECT 1 FROM app.assignable_agents($2::uuid[]) AS a (id) WHERE a.id = $1",
        [id, placeIds],
      )
    : null;
  return known?.rows[0]
    ? { status: "ok", id }
    : refuse(
        "Only an own agent with a token that may edit in a project of this task, for a token only the one it belongs to.",
      );
}

/**
 * Takes out the agents that may no longer edit their task, after its projects changed and under the lock of the tasks.
 * Returns those tasks, whose change the caller records.
 */
export async function releaseAgents(
  client: PoolClient,
  taskIds: string[],
): Promise<string[]> {
  if (taskIds.length === 0) return [];
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM app.release_task_agents($1::uuid[]) AS r (id)",
    [taskIds],
  );
  return rows.map(({ id }) => id);
}
