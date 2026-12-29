import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import { UUID } from "@/lib/tokens";

/**
 * Agents of the workspace in a place, for whoever manages it, in person. A role there comes from src/lib/places, like
 * that of a person. In a project the agent can also be offered for its tasks: then everybody who may edit one chooses it
 * at the field for the agent (src/lib/tasks/agent.ts). That gives the agent no right and ends with a role that edits.
 */

type Refusal = { status: "not_found" | "forbidden" };

async function managed<Result>(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  run: (
    client: Parameters<Parameters<typeof withActingAccount>[1]>[0],
  ) => Promise<Result>,
): Promise<Result | Refusal> {
  if (!UUID.test(placeId)) return { status: "not_found" };
  return withActingAccount<Result | Refusal>(actor, async (client) => {
    const may = (permission: "project.view" | "project.manage") =>
      clientHasPlacePermission(client, kind, placeId, permission);
    if (!(await may("project.view"))) return { status: "not_found" };
    return actor.tokenId === undefined && (await may("project.manage"))
      ? run(client)
      : { status: "forbidden" };
  });
}

/** Take accountId for addPlaceMember. */
export type AddableAgent = {
  accountId: string;
  name: string;
  description: string;
};

/** Those without a role in the place yet, by name. None for a personal area. */
export const listAddableAgents = (
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
): Promise<{ status: "ok"; agents: AddableAgent[] } | Refusal> =>
  managed(kind, actor, placeId, async (client) => {
    const { rows } = await client.query<AddableAgent>(
      `SELECT account_id AS "accountId", name, description FROM app.addable_agents($1)
        ORDER BY lower(name), account_id`,
      [placeId],
    );
    return { status: "ok" as const, agents: rows };
  });

export type ProjectAgent = {
  id: string;
  accountId: string;
  name: string;
  description: string;
  /** Whether everybody who may edit a task here can choose it. */
  offered: boolean;
};

/** Those whose role in the project edits, by name. */
export const listProjectAgents = (
  actor: Actor,
  projectId: string,
): Promise<{ status: "ok"; agents: ProjectAgent[] } | Refusal> =>
  managed("project", actor, projectId, async (client) => {
    const { rows } = await client.query<ProjectAgent>(
      `SELECT a.id, a.user_id AS "accountId", a.name, a.description,
              EXISTS (SELECT 1 FROM project_agent o WHERE o.project_id = pm.place_id AND o.agent_id = a.id) AS offered
         FROM place_member pm
         JOIN agent a ON a.user_id = pm.user_id AND a.workspace_id = pm.workspace_id AND a.deleted_at IS NULL
        WHERE pm.place_id = $1 AND app.role_has_permission(pm.role_id, 'project.edit')
        ORDER BY lower(a.name), a.id`,
      [projectId],
    );
    return { status: "ok" as const, agents: rows };
  });

/**
 * Offers the agent for the tasks of the project or takes that back. Tasks that name it already keep it: it leaves them
 * only with its right to edit them.
 */
export const setProjectAgent = (
  actor: Actor,
  projectId: string,
  agentId: string,
  offered: boolean,
): Promise<{ status: "changed" | "agent_not_found" } | Refusal> =>
  managed("project", actor, projectId, async (client) => {
    if (!UUID.test(agentId)) return { status: "agent_not_found" as const };
    if (!offered) {
      await client.query(
        "DELETE FROM project_agent WHERE project_id = $1 AND agent_id = $2",
        [projectId, agentId],
      );
      return { status: "changed" as const };
    }
    // The lock of whoever changes its role, before that is looked at.
    await client.query(
      "SELECT app.lock_assignee(a.user_id) FROM agent a WHERE a.id = $1",
      [agentId],
    );
    const { rowCount } = await client.query(
      `SELECT 1 FROM place_member pm
         JOIN agent a ON a.user_id = pm.user_id AND a.workspace_id = pm.workspace_id AND a.deleted_at IS NULL
        WHERE pm.place_id = $1 AND a.id = $2 AND app.role_has_permission(pm.role_id, 'project.edit')`,
      [projectId, agentId],
    );
    if (rowCount === 0) return { status: "agent_not_found" as const };
    await client.query(
      "INSERT INTO project_agent (project_id, agent_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [projectId, agentId],
    );
    return { status: "changed" as const };
  });
