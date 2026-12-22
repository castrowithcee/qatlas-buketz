import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import type { PoolClient } from "pg";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkFieldValues,
  fieldValuesSql,
  writeFieldValues,
  type FieldValues,
  type InvalidFieldValue,
} from "@/lib/fields";
import {
  clientHasProjectPermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { normalizeProjectName } from "./name";
import type { ProjectSharing } from "./sharing";

export * from "./members";
export * from "./sharing";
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
  /** Values of the fields of the project itself, not of its tasks. */
  customFields: FieldValues;
  /** Who shares its tasks with other projects. Null unless the actor manages the project. */
  sharing: ProjectSharing | null;
  version: number;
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
      `INSERT INTO place_member (place_id, workspace_id, user_id, role_id)
       SELECT $1, $2, $3, r.id
         FROM role r
        WHERE r.workspace_id IS NULL AND r.level = 'project'
          AND EXISTS (SELECT 1 FROM role_permission rp
                       WHERE rp.role_id = r.id AND rp.permission = 'project.manage')
        ORDER BY (SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id)
        LIMIT 1`,
      [id, workspaceId, actor.accountId],
    );
    await recordProject(client, { id, workspaceId, version: 1 });
    return { status: "created" as const, project: { id, name } };
  });
}

function recordProject(
  client: PoolClient,
  project: Pick<Project, "id" | "workspaceId" | "version">,
): Promise<void> {
  return recordChange(client, {
    workspaceId: project.workspaceId,
    projectId: project.id,
    objectType: "project",
    objectId: project.id,
    kind: "upsert",
    version: project.version,
  });
}

const PROJECT_COLUMNS = `p.id, p.workspace_id AS "workspaceId", p.name,
       p.archived_at IS NOT NULL AS archived, p.version,
       CASE WHEN app.has_project_permission(p.id, 'project.manage') THEN p.sharing END AS sharing,
       ${fieldValuesSql("project_id", "p.id")} AS "customFields", r.name AS "roleName"`;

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
         JOIN place_member pm ON pm.place_id = p.id AND pm.user_id = $2
         JOIN role r ON r.id = pm.role_id
        WHERE p.workspace_id = $1
        ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id`,
      [workspaceId, actor.accountId],
    );
    return result.rows;
  });
}

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type ProjectPageCursor = { name: string; id: string };

export type ProjectPage = {
  items: Project[];
  /** Where the next page starts; null on the last page. */
  next: ProjectPageCursor | null;
};

/**
 * One page of the actor's own projects in a workspace, archived ones included, sorted by
 * lower(name), id. Null when the actor is no member of the workspace or its token does not reach it.
 */
export function listProjectsPage(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: ProjectPageCursor | null },
): Promise<ProjectPage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]?.allowed) return null;
    // One extra row tells whether another page follows.
    const result = await client.query<Project & { sortName: string }>(
      `SELECT ${PROJECT_COLUMNS}, lower(p.name) AS "sortName"
         FROM project p
         JOIN place_member pm ON pm.place_id = p.id AND pm.user_id = $2
         JOIN role r ON r.id = pm.role_id
        WHERE p.workspace_id = $1
          AND ($3::text IS NULL OR (lower(p.name), p.id) > ($3::text, $4::uuid))
        ORDER BY lower(p.name), p.id
        LIMIT $5`,
      [
        workspaceId,
        actor.accountId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const rows = result.rows.slice(0, input.limit);
    const last = rows.at(-1);
    return {
      items: rows.map((row) => {
        const item: Project & { sortName?: string } = { ...row };
        delete item.sortName;
        return item;
      }),
      next:
        result.rows.length > input.limit && last
          ? { name: last.sortName, id: last.id }
          : null,
    };
  });
}

async function selectProject(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<Project | null> {
  const result = await client.query<Project>(
    `SELECT ${PROJECT_COLUMNS}
       FROM project p
       JOIN place_member pm ON pm.place_id = p.id AND pm.user_id = $2
       JOIN role r ON r.id = pm.role_id
      WHERE p.id = $1`,
    [projectId, actor.accountId],
  );
  return result.rows[0] ?? null;
}

/** One project by id; null when it does not exist or the actor is not a member. */
export function getProject(
  actor: Actor,
  projectId: string,
): Promise<Project | null> {
  if (!UUID.test(projectId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectProject(client, actor, projectId),
  );
}

export type ProjectChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  /** Archiving an archived project keeps its first archive time. */
  archived?: true;
  sharing?: ProjectSharing;
  /** New values by field id, null empties a field. */
  customFields?: Record<string, unknown>;
};

export type ChangeProjectResult =
  | { status: "changed"; project: Project }
  | { status: "not_found" | "forbidden" | "invalid_name" }
  | InvalidFieldValue
  | VersionConflict;

/**
 * Renames, archives, sets who shares the tasks and the values of the fields of the project itself.
 * Values alone need project.edit, everything else project.manage, which is "structure and members".
 * To an account that is no member the project does not exist.
 */
export async function changeProject(
  actor: Actor,
  projectId: string,
  change: ProjectChange,
): Promise<ChangeProjectResult> {
  const name =
    change.name === undefined ? undefined : normalizeProjectName(change.name);
  if (name === null) return { status: "invalid_name" };
  if (!UUID.test(projectId)) return { status: "not_found" };
  const valuesOnly =
    change.customFields !== undefined &&
    name === undefined &&
    change.archived === undefined &&
    change.sharing === undefined;
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return { status: "not_found" as const };
    }
    if (
      !(await clientHasProjectPermission(
        client,
        projectId,
        valuesOnly ? "project.edit" : "project.manage",
      ))
    ) {
      return { status: "forbidden" as const };
    }
    const conflict = await lockVersion(
      client,
      "project",
      projectId,
      change.version,
    );
    if (conflict) return conflict;
    const before = (await selectProject(client, actor, projectId))!;
    const fields = await checkFieldValues(client, {
      workspaceId: before.workspaceId,
      projectIds: [projectId],
      target: "project",
      values: change.customFields,
      current: before.customFields,
    });
    if (fields.status === "invalid") return fields;
    await writeFieldValues(
      client,
      before.workspaceId,
      { column: "project_id", id: projectId },
      fields.changes,
    );
    if (!valuesOnly) {
      await client.query(
        `UPDATE project
            SET name = COALESCE($2::text, name),
                archived_at = CASE WHEN $3::boolean THEN COALESCE(archived_at, now())
                                   ELSE archived_at END,
                version = version + $4::integer,
                sharing = COALESCE($5::text, sharing)
          WHERE id = $1`,
        [
          projectId,
          name ?? null,
          change.archived ?? false,
          // Values are part of the project. This only wakes the trigger, which sets the version.
          fields.changes.length > 0 ? 1 : 0,
          change.sharing ?? null,
        ],
      );
    } else if (fields.changes.length > 0) {
      // The policies let nobody without project.manage update the row itself.
      await client.query("SELECT app.count_project_version($1)", [projectId]);
    }
    const project = await selectProject(client, actor, projectId);
    await recordProject(client, project!);
    return { status: "changed" as const, project: project! };
  });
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
         JOIN place_member pm ON pm.place_id = p.id AND pm.user_id = $2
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
