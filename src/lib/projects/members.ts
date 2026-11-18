import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { withActingAccount } from "@/lib/db";
import { clientHasProjectPermission } from "@/lib/permissions";

/**
 * Project membership. Listing needs project.view, every change needs project.manage; both are
 * checked inside the transaction, where row level security enforces them again. Only accounts
 * that are members of the project's workspace can be added (the database enforces it with a
 * composite foreign key). Changes serialize per project because the last-manager check reads
 * other rows.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProjectRole = { id: string; name: string };
export type ProjectMember = {
  userId: string;
  name: string;
  /** Empty unless the actor manages the project: addresses are not shown to every member. */
  email: string;
  roleId: string;
  roleName: string;
  /** Guest of the workspace. Display only, no permission depends on it. */
  external: boolean;
};

export type ListProjectMembersResult =
  | {
      status: "ok";
      members: ProjectMember[];
      /** Assignable roles, the one with the fewest permissions first. */
      roles: ProjectRole[];
      canManage: boolean;
    }
  | { status: "forbidden" };

const ROLES_SQL = `SELECT r.id, r.name
     FROM role r
    WHERE r.level = 'project' AND (r.workspace_id IS NULL OR r.workspace_id = $1)
    ORDER BY (SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id),
             lower(r.name), r.id`;

// "Guest" is a label for the confirmation and the list, not an access check.
const EXTERNAL_SQL = `EXISTS (SELECT 1 FROM role wr WHERE wr.id = wm.role_id
                                AND wr.workspace_id IS NULL AND wr.key = 'guest')`;

export function listProjectMembers(
  actor: Actor,
  projectId: string,
): Promise<ListProjectMembersResult> {
  if (!UUID.test(projectId)) return Promise.resolve({ status: "forbidden" });
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return { status: "forbidden" as const };
    }
    const canManage = await clientHasProjectPermission(
      client,
      projectId,
      "project.manage",
    );
    const project = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
      [projectId],
    );
    const workspaceId = project.rows[0]!.workspaceId;
    const members = await client.query<ProjectMember>(
      `SELECT pm.user_id AS "userId", u.name,
              CASE WHEN $2::boolean THEN u.email ELSE '' END AS email,
              pm.role_id AS "roleId", r.name AS "roleName",
              ${EXTERNAL_SQL} AS external
         FROM project_member pm
         JOIN workspace_member wm ON wm.workspace_id = pm.workspace_id AND wm.user_id = pm.user_id
         JOIN auth_user u ON u.id = pm.user_id
         JOIN role r ON r.id = pm.role_id
        WHERE pm.project_id = $1
        ORDER BY lower(u.name), lower(u.email), pm.user_id`,
      [projectId, canManage],
    );
    const roles = await client.query<ProjectRole>(ROLES_SQL, [workspaceId]);
    return {
      status: "ok" as const,
      members: members.rows,
      roles: roles.rows,
      canManage,
    };
  });
}

export type AddCandidate = {
  userId: string;
  name: string;
  email: string;
  external: boolean;
  /** Suggested role: commenter for guests, editor for other members. */
  defaultRoleId: string;
};

export type FindCandidateResult =
  | { status: "ok"; candidate: AddCandidate; roles: ProjectRole[] }
  | {
      status:
        | "forbidden"
        | "invalid_email"
        | "not_workspace_member"
        | "already_member";
    };

// Default roles of a new project member by workspace role kind. A suggestion shown before the
// confirmation, not a check: the role chosen there is what is stored.
const DEFAULT_ROLE_GUEST = "project_commenter";
const DEFAULT_ROLE_MEMBER = "project_editor";

/**
 * Looks up an address among the workspace's members for the confirmation step: who would get
 * access, whether they are external, and the suggested role. Writes nothing. Needs project.manage.
 */
export function findAddCandidate(
  actor: Actor,
  projectId: string,
  rawEmail: string,
): Promise<FindCandidateResult> {
  const email = normalizeEmail(rawEmail);
  if (!UUID.test(projectId)) return Promise.resolve({ status: "forbidden" });
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!email) return { status: "invalid_email" as const };
    const project = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
      [projectId],
    );
    const workspaceId = project.rows[0]!.workspaceId;
    const found = await client.query<
      Omit<AddCandidate, "defaultRoleId"> & { already: boolean }
    >(
      `SELECT u.id AS "userId", u.name, u.email, ${EXTERNAL_SQL} AS external,
              EXISTS (SELECT 1 FROM project_member pm
                       WHERE pm.project_id = $1 AND pm.user_id = u.id) AS already
         FROM workspace_member wm
         JOIN auth_user u ON u.id = wm.user_id
        WHERE wm.workspace_id = $2 AND u.email = $3`,
      [projectId, workspaceId, email],
    );
    const row = found.rows[0];
    if (!row) return { status: "not_workspace_member" as const };
    if (row.already) return { status: "already_member" as const };
    const roles = await client.query<ProjectRole>(ROLES_SQL, [workspaceId]);
    const defaults = await client.query<{ id: string }>(
      `SELECT id FROM role WHERE workspace_id IS NULL AND level = 'project' AND key = $1`,
      [row.external ? DEFAULT_ROLE_GUEST : DEFAULT_ROLE_MEMBER],
    );
    return {
      status: "ok" as const,
      candidate: {
        userId: row.userId,
        name: row.name,
        email: row.email,
        external: row.external,
        defaultRoleId: defaults.rows[0]?.id ?? roles.rows[0]!.id,
      },
      roles: roles.rows,
    };
  });
}

export type AddProjectMemberResult =
  | { status: "added" }
  | {
      status:
        | "forbidden"
        | "invalid_role"
        | "not_workspace_member"
        | "already_member";
    };

export function addProjectMember(
  actor: Actor,
  projectId: string,
  input: { userId: string; roleId: string },
): Promise<AddProjectMemberResult> {
  if (!UUID.test(projectId)) return Promise.resolve({ status: "forbidden" });
  return withActingAccount(actor, async (client) => {
    await lockProject(client, projectId);
    if (
      !(await clientHasProjectPermission(client, projectId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!UUID.test(input.roleId)) return { status: "invalid_role" as const };
    if (!UUID.test(input.userId))
      return { status: "not_workspace_member" as const };
    const project = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
      [projectId],
    );
    const workspaceId = project.rows[0]!.workspaceId;
    const role = await client.query(
      `SELECT 1 FROM role
        WHERE id = $1 AND level = 'project' AND (workspace_id IS NULL OR workspace_id = $2)`,
      [input.roleId, workspaceId],
    );
    if (role.rowCount === 0) return { status: "invalid_role" as const };
    const member = await client.query(
      "SELECT 1 FROM workspace_member WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId, input.userId],
    );
    if (member.rowCount === 0)
      return { status: "not_workspace_member" as const };
    const inserted = await client.query(
      `INSERT INTO project_member (project_id, workspace_id, user_id, role_id)
       VALUES ($1, $2, $3, $4) ON CONFLICT (project_id, user_id) DO NOTHING`,
      [projectId, workspaceId, input.userId, input.roleId],
    );
    if (inserted.rowCount === 0) return { status: "already_member" as const };
    return { status: "added" as const };
  });
}

export type ChangeProjectMemberResult =
  | { status: "changed" | "removed" }
  | {
      status: "forbidden" | "invalid_role" | "unknown_member" | "last_manager";
    };

/** Serializes membership changes per project (advisory lock, as for workspace members). */
async function lockProject(
  client: { query: (text: string, values: unknown[]) => Promise<unknown> },
  projectId: string,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `project-members:${projectId}`,
  ]);
}

type Query = {
  query: <R>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
};

/**
 * Whether the project would be left without anyone holding project.manage. "Last manager" means
 * the last holder of that permission, not a role name.
 */
async function leavesNoManager(
  client: Query,
  projectId: string,
  userId: string,
  newRoleId: string | null,
): Promise<boolean> {
  const others = await client.query<{ n: string }>(
    `SELECT count(*) AS n
       FROM project_member pm
       JOIN role_permission rp ON rp.role_id = pm.role_id AND rp.permission = 'project.manage'
      WHERE pm.project_id = $1 AND pm.user_id <> $2`,
    [projectId, userId],
  );
  if (Number(others.rows[0]!.n) > 0) return false;
  if (!newRoleId) return true;
  const keeps = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM role_permission
                     WHERE role_id = $1 AND permission = 'project.manage') AS ok`,
    [newRoleId],
  );
  return !keeps.rows[0]!.ok;
}

export function changeProjectMemberRole(
  actor: Actor,
  projectId: string,
  userId: string,
  roleId: string,
): Promise<ChangeProjectMemberResult> {
  return changeMember(actor, projectId, userId, roleId);
}

export function removeProjectMember(
  actor: Actor,
  projectId: string,
  userId: string,
): Promise<ChangeProjectMemberResult> {
  return changeMember(actor, projectId, userId, null);
}

// roleId null removes the member.
async function changeMember(
  actor: Actor,
  projectId: string,
  userId: string,
  roleId: string | null,
): Promise<ChangeProjectMemberResult> {
  if (!UUID.test(projectId)) return { status: "forbidden" };
  return withActingAccount(actor, async (client) => {
    await lockProject(client, projectId);
    // After the lock: a revocation that committed meanwhile is seen here.
    if (
      !(await clientHasProjectPermission(client, projectId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (!UUID.test(userId)) return { status: "unknown_member" as const };
    if (roleId !== null) {
      if (!UUID.test(roleId)) return { status: "invalid_role" as const };
      const role = await client.query(
        `SELECT 1 FROM role r JOIN project p ON p.id = $2
          WHERE r.id = $1 AND r.level = 'project'
            AND (r.workspace_id IS NULL OR r.workspace_id = p.workspace_id)`,
        [roleId, projectId],
      );
      if (role.rowCount === 0) {
        return { status: "invalid_role" as const };
      }
    }
    const member = await client.query(
      "SELECT 1 FROM project_member WHERE project_id = $1 AND user_id = $2",
      [projectId, userId],
    );
    if (member.rowCount === 0) return { status: "unknown_member" as const };
    if (await leavesNoManager(client, projectId, userId, roleId)) {
      return { status: "last_manager" as const };
    }
    if (roleId === null) {
      await client.query(
        "DELETE FROM project_member WHERE project_id = $1 AND user_id = $2",
        [projectId, userId],
      );
      return { status: "removed" as const };
    }
    await client.query(
      "UPDATE project_member SET role_id = $3 WHERE project_id = $1 AND user_id = $2",
      [projectId, userId, roleId],
    );
    return { status: "changed" as const };
  });
}
