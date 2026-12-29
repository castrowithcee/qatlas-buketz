import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

/** The instructions that apply to the acting agent and its work. */

export type InstructionsSource = {
  source: "workspace" | "project" | "agent";
  /** Of the workspace, project or agent. */
  id: string;
  name: string;
  /** Where they apply, that of a project too. Null for an agent, which works in several. */
  workspace: { id: string; name: string } | null;
  version: number;
};
export type ApplyingInstructions = InstructionsSource & { text: string };

type Work = {
  /** Unknown and hidden ones are left out without a word. */
  projects?: readonly string[];
  workspaces?: readonly string[];
};

/**
 * From the general to the specific: workspaces, projects, the acting agent. A project brings its workspace along. Without
 * any work named every workspace the actor reaches counts, but no project. Those without a text are left out.
 */
async function select<T extends InstructionsSource>(
  client: PoolClient,
  { projects = [], workspaces = [] }: Work,
  columns = "",
): Promise<T[]> {
  const { rows } = await client.query<T>(
    `SELECT CASE WHEN i.agent_id IS NOT NULL THEN 'agent' WHEN i.project_id IS NOT NULL THEN 'project'
                 ELSE 'workspace' END AS source,
            i.id, COALESCE(p.name, a.name, w.name) AS name,
            CASE WHEN w.id IS NOT NULL THEN json_build_object('id', w.id, 'name', w.name) END AS workspace,
            i.version${columns}
       FROM instructions i
       LEFT JOIN workspace w ON w.id = i.workspace_id
       LEFT JOIN project p ON p.id = i.project_id
       LEFT JOIN agent a ON a.id = i.agent_id
      WHERE i.text <> '' AND i.id IN (
              SELECT x.id FROM project x WHERE x.id = ANY ($1::uuid[])
              UNION ALL
              SELECT x.workspace_id FROM project x WHERE x.id = ANY ($1::uuid[])
              UNION ALL
              SELECT m.workspace_id FROM workspace_member m
               WHERE m.user_id = app.acting_account()
                 AND (m.workspace_id = ANY ($2::uuid[]) OR $3::boolean)
              UNION ALL
              SELECT t.agent_id FROM api_token t WHERE t.id = app.acting_token())
      ORDER BY i.agent_id IS NOT NULL, i.project_id IS NOT NULL, lower(w.name), w.id, lower(p.name), i.id`,
    [projects, workspaces, projects.length + workspaces.length === 0],
  );
  return rows;
}

export const listApplyingInstructions = (
  actor: Actor,
  work: Work,
): Promise<ApplyingInstructions[]> =>
  withActingAccount(actor, (client) => select(client, work, ", i.text"));

/** Those for work on the task, without their texts, inside a transaction of the actor. */
export async function selectTaskInstructions(
  client: PoolClient,
  taskId: string,
): Promise<InstructionsSource[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT project_id AS id FROM task_project WHERE task_id = $1",
    [taskId],
  );
  return rows.length === 0
    ? []
    : select(client, { projects: rows.map(({ id }) => id) });
}
