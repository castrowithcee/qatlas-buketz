import type { PoolClient } from "pg";

/** The agent that is to do a task. Everybody who sees the task learns its name and whose it is. */
export type TaskAgent = {
  id: string;
  name: string;
  account: { id: string; name: string };
  /** An agent of the workspace, which belongs to no person: account is the virtual one that it acts as. */
  workspace?: true;
};

/** One that a view or a task can name. Selectable: one that can be entered there. */
export type OfferedAgent = TaskAgent & {
  selectable: boolean;
  /** Of a selectable one: whether it has a token that is not revoked. */
  connected?: boolean;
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

/** The agents that can be entered in one of these places: own ones and those of the workspace that are offered there, by name. */
export async function selectAssignableAgents(
  client: PoolClient,
  placeIds: string[],
): Promise<OfferedAgent[]> {
  const { rows } = await client.query<{ agent: OfferedAgent }>(
    `SELECT json_strip_nulls(json_build_object(
              'id', a.id, 'name', a.name, 'account', json_build_object('id', u.id, 'name', u.name),
              'workspace', CASE WHEN a.workspace_id IS NOT NULL THEN true END,
              'selectable', true,
              'connected', app.is_agent_connected(a.id)
            )) AS agent
       FROM agent a JOIN auth_user u ON u.id = a.user_id
      WHERE a.id IN (SELECT app.assignable_agents($1::uuid[]))
      ORDER BY lower(a.name), a.id`,
    [placeIds],
  );
  return rows.map(({ agent }) => agent);
}

/**
 * The agents that a view of these projects can name: those their tasks name, with assignee only the tasks of that
 * account, and those that can be entered there. By name.
 */
export async function selectViewAgents(
  client: PoolClient,
  projectIds: string[],
  assignee: string | null = null,
): Promise<OfferedAgent[]> {
  const { rows } = await client.query<{ agent: TaskAgent | null }>(
    `SELECT app.shown_agent(n.agent_id, n.task_id) AS agent
       FROM (SELECT DISTINCT ON (t.agent_id) t.agent_id, t.id AS task_id
               FROM task t JOIN task_project tp ON tp.task_id = t.id
              WHERE tp.project_id = ANY ($1::uuid[]) AND t.agent_id IS NOT NULL
                AND ($2::uuid IS NULL OR t.assignee_id = $2::uuid)
              ORDER BY t.agent_id, t.id) n`,
    [projectIds, assignee],
  );
  const agents = new Map<string, OfferedAgent>(
    rows.flatMap(({ agent }) =>
      agent ? [[agent.id, { ...agent, selectable: false }] as const] : [],
    ),
  );
  for (const agent of await selectAssignableAgents(client, projectIds)) {
    agents.set(agent.id, agent);
  }
  return [...agents.values()].sort(
    (a, b) => a.name.localeCompare(b.name, "de") || a.id.localeCompare(b.id),
  );
}

/** How an agent reads where there is room for one line. */
export const agentLabel = ({ name, account, workspace }: TaskAgent) =>
  `${name} (${workspace ? "Workspace" : account.name})`;

/**
 * The id to store for a new value of the field, by the rules of app.check_task_agent: only an own agent that may edit in
 * one of the places, or one of the workspace that is offered there. A token enters its own agent alone, where there is none, and takes out nobody else.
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
        "Only an own agent that may edit in a project of this task with one of its tokens, or one of the workspace that is offered in such a project. For a token only the one it belongs to.",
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
