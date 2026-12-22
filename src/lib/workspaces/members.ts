import { checkWorkspacePermission } from "@/lib/auth/access";
import { readAuthEnv } from "@/lib/auth/config";
import { normalizeEmail } from "@/lib/auth/email";
import { accountActor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { issueInvitation } from "@/lib/invitations";
import { errorFields, log } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { isLastManagerError } from "@/lib/projects/last-manager";

/**
 * Member management of a workspace. Every operation needs the permission members.manage in that
 * workspace and a confirmed TOTP (checkWorkspacePermission), also the listing: the page is an
 * administration page and shows addresses of all members. Mutations check the permission again
 * inside their transaction, where row level security enforces it a third time.
 */

type Denied = "unauthenticated" | "forbidden" | "totp_required";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WorkspaceRole = { id: string; name: string };
export type WorkspaceMember = {
  userId: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
};
export type WorkspaceInvitation = {
  id: string;
  email: string;
  roleName: string;
  expiresAt: Date;
  expired: boolean;
};

export type ListMembersResult =
  | {
      status: "ok";
      workspaceName: string;
      members: WorkspaceMember[];
      /** Roles that can be assigned here, the one with the fewest permissions first. */
      roles: WorkspaceRole[];
      invitations: WorkspaceInvitation[];
    }
  | { status: Denied };

export async function listMembers(
  headers: Headers,
  workspaceId: string,
): Promise<ListMembersResult> {
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  if (!check.ok) return { status: check.reason };
  const accountId = check.session.user.id;

  return withActingAccount(accountActor(accountId), async (client) => {
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "members.manage",
      ))
    ) {
      return { status: "forbidden" as const };
    }
    const workspace = await client.query<{ name: string }>(
      "SELECT name FROM workspace WHERE id = $1",
      [workspaceId],
    );
    const members = await client.query<WorkspaceMember>(
      `SELECT m.user_id AS "userId", u.name, u.email, m.role_id AS "roleId", r.name AS "roleName"
         FROM workspace_member m
         JOIN auth_user u ON u.id = m.user_id
         JOIN role r ON r.id = m.role_id
        WHERE m.workspace_id = $1
        ORDER BY lower(u.email), m.user_id`,
      [workspaceId],
    );
    const roles = await client.query<WorkspaceRole>(
      `SELECT r.id, r.name
         FROM role r
        WHERE r.level = 'workspace' AND (r.workspace_id IS NULL OR r.workspace_id = $1)
        ORDER BY (SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id),
                 lower(r.name), r.id`,
      [workspaceId],
    );
    // app.invitation has no row level security: this filter is the access check, and it runs
    // only after the permission for exactly this workspace was confirmed above.
    const invitations = await client.query<WorkspaceInvitation>(
      `SELECT i.id, i.email, r.name AS "roleName", i.expires_at AS "expiresAt",
              i.expires_at <= now() AS expired
         FROM invitation i
         JOIN role r ON r.id = i.role_id
        WHERE i.workspace_id = $1 AND i.accepted_at IS NULL
        ORDER BY i.created_at DESC, i.id
        LIMIT 200`,
      [workspaceId],
    );
    return {
      status: "ok" as const,
      workspaceName: workspace.rows[0]?.name ?? "",
      members: members.rows,
      roles: roles.rows,
      invitations: invitations.rows,
    };
  });
}

export function addedMailText(
  workspaceName: string,
  roleName: string,
  url: string,
): Omit<Mail, "to"> {
  return {
    subject: "Buketz: Du wurdest einem Workspace hinzugefügt",
    text:
      `Du wurdest zum Workspace „${workspaceName}“ in Buketz hinzugefügt. Deine Rolle: ${roleName}.\n\n` +
      `Du findest ihn nach der Anmeldung auf der Startseite: ${url}`,
  };
}

export type AddMemberResult =
  | { status: "added"; email: string; mailed: boolean }
  | { status: "invited"; email: string; replaced: boolean }
  | { status: Denied }
  | {
      status:
        | "invalid_email"
        | "invalid_role"
        | "already_member"
        | "account_exists"
        | "mail_failed";
    };

/**
 * Adds an address to the workspace. An existing account (with or without password) becomes a
 * member at once and gets a mail. An unknown address gets an invitation carrying workspace and
 * role; the membership arises when it is accepted.
 */
export async function addMember(
  headers: Headers,
  workspaceId: string,
  input: { email: string; roleId: string; name?: string },
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<AddMemberResult> {
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  if (!check.ok) return { status: check.reason };
  const actor = check.session.user.id;
  const email = normalizeEmail(input.email);
  if (!email) return { status: "invalid_email" };
  if (!UUID.test(input.roleId)) return { status: "invalid_role" };

  const outcome = await withActingAccount(
    accountActor(actor),
    async (client) => {
      if (
        !(await clientHasWorkspacePermission(
          client,
          workspaceId,
          "members.manage",
        ))
      ) {
        return { status: "forbidden" as const };
      }
      const role = await client.query<{ name: string }>(
        "SELECT name FROM role WHERE id = $1 AND level = 'workspace' AND (workspace_id IS NULL OR workspace_id = $2)",
        [input.roleId, workspaceId],
      );
      if (!role.rows[0]) return { status: "invalid_role" as const };
      const workspace = await client.query<{ name: string }>(
        "SELECT name FROM workspace WHERE id = $1",
        [workspaceId],
      );
      const workspaceName = workspace.rows[0]!.name;
      const roleName = role.rows[0].name;

      // Accounts are global; only the account's existence is looked at here, nothing else of it.
      const account = await client.query<{ id: string }>(
        "SELECT id FROM auth_user WHERE email = $1",
        [email],
      );
      const userId = account.rows[0]?.id;
      if (!userId) return { status: "unknown" as const, workspaceName };

      const inserted = await client.query(
        `INSERT INTO workspace_member (workspace_id, user_id, role_id)
       VALUES ($1, $2, $3) ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        [workspaceId, userId, input.roleId],
      );
      if (inserted.rowCount === 0) return { status: "already_member" as const };
      return { status: "added" as const, workspaceName, roleName };
    },
  );

  if (outcome.status === "added") {
    const url = readAuthEnv().publicUrl.href;
    let mailed = true;
    try {
      await deliver({
        to: email,
        ...addedMailText(outcome.workspaceName, outcome.roleName, url),
      });
    } catch (error) {
      // The membership stands: the account sees the workspace on its next visit.
      mailed = false;
      log("error", "member mail failed", {
        workspace: workspaceId,
        ...errorFields(error),
      });
    }
    return { status: "added", email, mailed };
  }
  if (outcome.status === "unknown") {
    const invited = await issueInvitation(
      {
        email,
        name: input.name,
        invitedBy: actor,
        workspace: {
          id: workspaceId,
          name: outcome.workspaceName,
          roleId: input.roleId,
        },
      },
      deliver,
    );
    return invited.status === "sent"
      ? { status: "invited", email, replaced: invited.replaced }
      : { status: invited.status };
  }
  return { status: outcome.status };
}

export type ChangeMemberResult =
  | { status: "changed" | "removed" }
  | { status: Denied }
  | {
      status:
        | "invalid_role"
        | "unknown_member"
        | "last_admin"
        | "last_project_manager";
    };

/**
 * Serializes member changes per workspace. The last-admin check reads other rows, so two
 * concurrent requests could otherwise each see the other's member and both remove one.
 * An advisory lock avoids locking the workspace row, which the acting account may not update.
 */
async function lockWorkspace(
  client: { query: (text: string, values: unknown[]) => Promise<unknown> },
  workspaceId: string,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `workspace-members:${workspaceId}`,
  ]);
}

/**
 * Whether the workspace would be left without anyone who may manage members. "Last admin" means
 * the last holder of members.manage, not a role: a custom role with that permission counts, a
 * role merely named admin does not.
 */
async function leavesNoManager(
  client: {
    query: <R>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
  },
  workspaceId: string,
  userId: string,
  newRoleId: string | null,
): Promise<boolean> {
  const others = await client.query<{ n: string }>(
    `SELECT count(*) AS n
       FROM workspace_member m
       JOIN role_permission rp ON rp.role_id = m.role_id AND rp.permission = 'members.manage'
      WHERE m.workspace_id = $1 AND m.user_id <> $2`,
    [workspaceId, userId],
  );
  if (Number(others.rows[0]!.n) > 0) return false;
  if (!newRoleId) return true;
  const keeps = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM role_permission
                     WHERE role_id = $1 AND permission = 'members.manage') AS ok`,
    [newRoleId],
  );
  return !keeps.rows[0]!.ok;
}

export function changeMemberRole(
  headers: Headers,
  workspaceId: string,
  userId: string,
  roleId: string,
): Promise<ChangeMemberResult> {
  return changeMember(headers, workspaceId, userId, roleId);
}

export function removeMember(
  headers: Headers,
  workspaceId: string,
  userId: string,
): Promise<ChangeMemberResult> {
  return changeMember(headers, workspaceId, userId, null);
}

// roleId null removes the member.
async function changeMember(
  headers: Headers,
  workspaceId: string,
  userId: string,
  roleId: string | null,
): Promise<ChangeMemberResult> {
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  if (!check.ok) return { status: check.reason };
  if (!UUID.test(userId)) return { status: "unknown_member" };
  if (roleId !== null && !UUID.test(roleId)) return { status: "invalid_role" };

  return withActingAccount<ChangeMemberResult>(
    accountActor(check.session.user.id),
    async (client) => {
      await lockWorkspace(client, workspaceId);
      // After the lock: a revocation that committed meanwhile is seen here.
      if (
        !(await clientHasWorkspacePermission(
          client,
          workspaceId,
          "members.manage",
        ))
      ) {
        return { status: "forbidden" as const };
      }
      if (roleId !== null) {
        const role = await client.query(
          "SELECT 1 FROM role WHERE id = $1 AND level = 'workspace' AND (workspace_id IS NULL OR workspace_id = $2)",
          [roleId, workspaceId],
        );
        if (role.rowCount === 0) return { status: "invalid_role" as const };
      }
      const member = await client.query(
        "SELECT 1 FROM workspace_member WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId, userId],
      );
      if (member.rowCount === 0) return { status: "unknown_member" as const };
      if (await leavesNoManager(client, workspaceId, userId, roleId)) {
        return { status: "last_admin" as const };
      }
      if (roleId === null) {
        await client.query(
          "DELETE FROM workspace_member WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId],
        );
        return { status: "removed" as const };
      }
      await client.query(
        "UPDATE workspace_member SET role_id = $3 WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId, userId, roleId],
      );
      return { status: "changed" as const };
    },
  ).catch((error: unknown) => {
    // Ending the membership would end those in its projects as well.
    if (isLastManagerError(error)) {
      return { status: "last_project_manager" as const };
    }
    throw error;
  });
}
