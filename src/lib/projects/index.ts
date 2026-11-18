import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientHasProjectPermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import { normalizeProjectName } from "./name";

export * from "./members";
export { normalizeProjectName, PROJECT_NAME_MAX_LENGTH } from "./name";

export const PRODUCT_NAME = "Buketz";

/**
 * Project operations. They take the Actor and reach project tables only through
 * withActingAccount, so row level security applies: a project is visible only to its members
 * (who are also members of the workspace). Each operation additionally checks its permission
 * inside its transaction. No operation asks for a role name.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Project = {
  id: string;
  workspaceId: string;
  name: string;
  archived: boolean;
  roleName: string;
};

export type CreateProjectResult =
  | { status: "created"; project: { id: string; name: string } }
  | { status: "forbidden" | "invalid_name" };

/**
 * Creates a project in the workspace and makes the actor its manager. Needs projects.create in
 * the workspace. The row is inserted without RETURNING under an id made here: it does not pass
 * the SELECT policy before the first membership exists, which follows in the same transaction.
 */
export async function createProject(
  actor: Actor,
  workspaceId: string,
  rawName: string,
): Promise<CreateProjectResult> {
  const name = normalizeProjectName(rawName);
  if (!name) return { status: "invalid_name" };
  if (!UUID.test(workspaceId)) return { status: "forbidden" };
  const id = randomUUID();

  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      ))
    ) {
      return { status: "forbidden" as const };
    }
    await client.query(
      "INSERT INTO project (id, workspace_id, name) VALUES ($1, $2, $3)",
      [id, workspaceId, name],
    );
    // The creator gets the predefined project role that carries project.manage.
    await client.query(
      `INSERT INTO project_member (project_id, workspace_id, user_id, role_id)
       SELECT $1, $2, $3, r.id
         FROM role r
        WHERE r.workspace_id IS NULL AND r.level = 'project'
          AND EXISTS (SELECT 1 FROM role_permission rp
                       WHERE rp.role_id = r.id AND rp.permission = 'project.manage')
        ORDER BY (SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id)
        LIMIT 1`,
      [id, workspaceId, actor.accountId],
    );
    return { status: "created" as const, project: { id, name } };
  });
}

const PROJECT_COLUMNS = `p.id, p.workspace_id AS "workspaceId", p.name,
       p.archived_at IS NOT NULL AS archived, r.name AS "roleName"`;

/**
 * The actor's own projects in a workspace (archived ones included, flagged). Empty for an
 * account without membership in the workspace, whatever its administration rights.
 */
export function listProjects(
  actor: Actor,
  workspaceId: string,
): Promise<Project[]> {
  if (!UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS}
         FROM project p
         JOIN project_member pm ON pm.project_id = p.id AND pm.user_id = $2
         JOIN role r ON r.id = pm.role_id
        WHERE p.workspace_id = $1
        ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id`,
      [workspaceId, actor.accountId],
    );
    return result.rows;
  });
}

/** One project by id; null when it does not exist or the actor is not a member. */
export function getProject(
  actor: Actor,
  projectId: string,
): Promise<Project | null> {
  if (!UUID.test(projectId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS}
         FROM project p
         JOIN project_member pm ON pm.project_id = p.id AND pm.user_id = $2
         JOIN role r ON r.id = pm.role_id
        WHERE p.id = $1`,
      [projectId, actor.accountId],
    );
    return result.rows[0] ?? null;
  });
}

export type ChangeProjectResult =
  { status: "renamed" | "archived" } | { status: "forbidden" | "invalid_name" };

// project.manage is "structure and members"; renaming and archiving are structure.
async function updateProject(
  actor: Actor,
  projectId: string,
  set: string,
  values: unknown[],
  done: "renamed" | "archived",
): Promise<ChangeProjectResult> {
  if (!UUID.test(projectId)) return { status: "forbidden" };
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    await client.query(`UPDATE project SET ${set} WHERE id = $1`, [
      projectId,
      ...values,
    ]);
    return { status: done };
  });
}

export async function renameProject(
  actor: Actor,
  projectId: string,
  rawName: string,
): Promise<ChangeProjectResult> {
  const name = normalizeProjectName(rawName);
  if (!name) return { status: "invalid_name" };
  return updateProject(actor, projectId, "name = $2", [name], "renamed");
}

/** Archives the project; archiving an archived project keeps its first archive time. */
export function archiveProject(
  actor: Actor,
  projectId: string,
): Promise<ChangeProjectResult> {
  return updateProject(
    actor,
    projectId,
    "archived_at = COALESCE(archived_at, now())",
    [],
    "archived",
  );
}

export type WorkspaceProjects = {
  workspaceName: string;
  projects: Project[];
  canCreate: boolean;
};

/**
 * What the project list page of a workspace shows: the actor's own projects and whether they may
 * create one. Null when the actor is no member of the workspace (the page then does not exist).
 */
export function getWorkspaceProjects(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceProjects | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const workspace = await client.query<{ name: string }>(
      `SELECT w.name FROM workspace w
        WHERE w.id = $1 AND EXISTS (SELECT 1 FROM workspace_member m
                                     WHERE m.workspace_id = w.id AND m.user_id = $2)`,
      [workspaceId, actor.accountId],
    );
    if (!workspace.rows[0]) return null;
    const projects = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS}
         FROM project p
         JOIN project_member pm ON pm.project_id = p.id AND pm.user_id = $2
         JOIN role r ON r.id = pm.role_id
        WHERE p.workspace_id = $1
        ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id`,
      [workspaceId, actor.accountId],
    );
    return {
      workspaceName: workspace.rows[0].name,
      projects: projects.rows,
      canCreate: await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      ),
    };
  });
}
