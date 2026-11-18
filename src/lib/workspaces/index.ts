import {
  checkInstanceAdmin,
  getSessionFor,
  type InstanceAdminCheck,
} from "@/lib/auth/access";
import { normalizeEmail } from "@/lib/auth/email";
import { accountActor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { normalizeWorkspaceName } from "./name";

/**
 * Workspace operations. Each one checks the caller itself and reaches the domain tables only
 * through withActingAccount, so row level security applies on top of these checks.
 */

type Denied = Exclude<InstanceAdminCheck, { ok: true }>["reason"];

export type WorkspaceSummary = { id: string; name: string };
export type OwnWorkspace = WorkspaceSummary & { canManageMembers: boolean };
export type WorkspaceOverview = WorkspaceSummary & {
  admins: { name: string; email: string }[];
};

export type CreateWorkspaceResult =
  | { status: "created"; id: string; name: string; adminEmail: string }
  | { status: Denied }
  | { status: "invalid_name" | "invalid_email" | "unknown_account" };

/**
 * Creates a workspace and makes an existing account its first admin, in one transaction.
 * Instance admin with confirmed TOTP only. Naming a foreign account as admin is allowed on
 * purpose: accounts are global and the instance admin may already see them.
 */
export async function createWorkspace(
  headers: Headers,
  input: { name: string; adminEmail: string },
): Promise<CreateWorkspaceResult> {
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  const name = normalizeWorkspaceName(input.name);
  if (!name) return { status: "invalid_name" };
  const adminEmail = normalizeEmail(input.adminEmail);
  if (!adminEmail) return { status: "invalid_email" };

  return withActingAccount(
    accountActor(check.session.user.id),
    async (client) => {
      const account = await client.query<{ id: string }>(
        "SELECT id FROM auth_user WHERE email = $1",
        [adminEmail],
      );
      const adminId = account.rows[0]?.id;
      if (!adminId) return { status: "unknown_account" as const };

      const workspace = await client.query<{ id: string }>(
        "INSERT INTO workspace (name) VALUES ($1) RETURNING id",
        [name],
      );
      const id = workspace.rows[0]!.id;
      await client.query(
        `INSERT INTO workspace_member (workspace_id, user_id, role_id)
       VALUES ($1, $2, (SELECT id FROM role WHERE workspace_id IS NULL AND key = 'admin'))`,
        [id, adminId],
      );
      return { status: "created" as const, id, name, adminEmail };
    },
  );
}

/**
 * The workspaces the signed-in account is a member of. Filters by membership explicitly:
 * an instance admin may read every workspace row, but this list is not the administration.
 */
export async function listOwnWorkspaces(
  headers: Headers,
): Promise<OwnWorkspace[]> {
  const session = await getSessionFor(headers);
  if (!session) return [];
  const accountId = session.user.id;
  return withActingAccount(accountActor(accountId), async (client) => {
    const result = await client.query<OwnWorkspace>(
      `SELECT w.id, w.name,
              app.has_workspace_permission(w.id, 'members.manage') AS "canManageMembers"
         FROM workspace w
        WHERE EXISTS (SELECT 1 FROM workspace_member m
                       WHERE m.workspace_id = w.id AND m.user_id = $1)
        ORDER BY lower(w.name), w.id`,
      [accountId],
    );
    return result.rows;
  });
}

export type ListAllWorkspacesResult =
  { status: "ok"; workspaces: WorkspaceOverview[] } | { status: Denied };

/** Administration list for the instance admin: name and admins of every workspace, nothing else. */
export async function listAllWorkspaces(
  headers: Headers,
): Promise<ListAllWorkspacesResult> {
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  return withActingAccount(
    accountActor(check.session.user.id),
    async (client) => {
      // Only admin memberships are joined, also for workspaces the instance admin belongs to.
      const result = await client.query<WorkspaceOverview>(
        `SELECT w.id, w.name,
              COALESCE(json_agg(json_build_object('name', u.name, 'email', u.email)
                                ORDER BY u.email) FILTER (WHERE u.id IS NOT NULL), '[]') AS admins
         FROM workspace w
         LEFT JOIN (workspace_member m
                    JOIN role r ON r.id = m.role_id AND r.workspace_id IS NULL AND r.key = 'admin')
                ON m.workspace_id = w.id
         LEFT JOIN auth_user u ON u.id = m.user_id
        GROUP BY w.id
        ORDER BY lower(w.name), w.id`,
      );
      return { status: "ok" as const, workspaces: result.rows };
    },
  );
}
