import type { PoolClient } from "pg";
import { checkWorkspacePermission } from "@/lib/auth/access";
import { readAuthEnv } from "@/lib/auth/config";
import { normalizeEmail } from "@/lib/auth/email";
import { accountActor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { issueInvitation } from "@/lib/invitations";
import {
  withInvitationMail,
  type InvitationLimited,
} from "@/lib/invitations/limit";
import { errorFields, log } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";
import { isSearchable, type PeopleCursor } from "@/lib/people/rules";
import type { Pool } from "@/lib/people/scopes";
import { afterSql, foundSql, groupsSql, statement } from "@/lib/people/search";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { isLastManagerError } from "@/lib/places";
import { OFFERED_ROLE_COLUMNS, OFFERED_ROLE_ORDER } from "@/lib/places/roles";

/**
 * Member management of a workspace. Every operation needs the permission members.manage in that
 * workspace and a confirmed TOTP (checkWorkspacePermission), also the listing: the page is an
 * administration page and shows addresses of all members. Mutations check the permission again
 * inside their transaction, where row level security enforces it a third time.
 *
 * Agents of the workspace (src/lib/agents) are no members, although the database gives each a membership.
 *
 * Nobody gives a role with permissions they do not hold, and only an owner (places.manage) changes
 * or removes an owner or replaces their invitation. The database refuses both as well.
 */

type Denied = "unauthenticated" | "forbidden" | "totp_required";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WorkspaceRole = {
  id: string;
  name: string;
  permissions: string[];
  /** Holds places.manage, whatever the role is called. */
  isOwner: boolean;
};
export type WorkspaceMember = {
  userId: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
  /** Holds places.manage, whatever the role is called. */
  isOwner: boolean;
  /** Whether the acting account may change the role and end the membership: not of an owner, unless it is one. */
  canChange: boolean;
  /** Those that the acting account sees, by name. */
  groups: { id: string; name: string }[];
};
export type WorkspaceInvitation = {
  id: string;
  email: string;
  roleName: string;
  expiresAt: Date;
  expired: boolean;
  /** As for a member: only an owner replaces or withdraws the invitation of an owner. */
  canChange: boolean;
};

/** What narrows the list down. All of it has to match. */
export type MembersQuery = {
  /** What somebody typed: every word has to be in the name, the address or the name of a group. */
  text?: string;
  roleId?: string;
  /** One of the groups that the acting account sees. */
  groupId?: string;
  limit: number;
  after?: PeopleCursor | null;
};

export type ListMembersResult =
  | {
      status: "ok";
      workspaceName: string;
      /** By name, with a text the best match first. */
      members: WorkspaceMember[];
      /** Where the next page starts; null on the last page. */
      next: PeopleCursor | null;
      /** How many match on all pages. */
      total: number;
      /** Roles the acting account can assign here, the one with the fewest permissions first. */
      roles: WorkspaceRole[];
      /** For a filter: those that somebody has here or can be given, in the same order. */
      allRoles: { id: string; name: string }[];
      invitations: WorkspaceInvitation[];
    }
  | { status: Denied };

export async function listMembers(
  headers: Headers,
  workspaceId: string,
  query: MembersQuery = { limit: 50 },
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
    const found = await selectMembers(client, workspaceId, query);
    const roles = await client.query<
      WorkspaceRole & { assignable: boolean; held: boolean }
    >(
      `SELECT ${OFFERED_ROLE_COLUMNS}, app.role_has_permission(r.id, 'places.manage') AS "isOwner",
              app.may_assign_role($1, r.id) AS assignable,
              EXISTS (SELECT FROM workspace_member m WHERE m.workspace_id = $1 AND m.role_id = r.id) AS held
         FROM role r
        WHERE r.level = 'workspace' AND (r.workspace_id IS NULL OR r.workspace_id = $1)
        ORDER BY ${OFFERED_ROLE_ORDER}`,
      [workspaceId],
    );
    // app.invitation has no row level security: this filter is the access check, and it runs
    // only after the permission for exactly this workspace was confirmed above.
    const invitations = await client.query<WorkspaceInvitation>(
      `SELECT i.id, i.email, r.name AS "roleName", i.expires_at AS "expiresAt",
              i.expires_at <= now() AS expired,
              app.may_change_holder(i.workspace_id, i.role_id) AS "canChange"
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
      ...found,
      roles: roles.rows
        .filter(({ assignable }) => assignable)
        .map(({ id, name, permissions, isOwner }) => ({
          ...{ id, name, permissions, isOwner },
        })),
      allRoles: roles.rows
        .filter(({ assignable, held }) => assignable || held)
        .map(({ id, name }) => ({ id, name })),
      invitations: invitations.rows,
    };
  });
}

async function selectMembers(
  client: PoolClient,
  workspaceId: string,
  { text = "", roleId, groupId, limit, after }: MembersQuery,
): Promise<{
  members: WorkspaceMember[];
  next: PeopleCursor | null;
  total: number;
}> {
  const filters = [roleId, groupId].filter((id) => id !== undefined);
  if (!isSearchable(text) || !filters.every((id) => UUID.test(id))) {
    return { members: [], next: null, total: 0 };
  }
  const { values, arg } = statement();
  const ws = `${arg(workspaceId)}::uuid`;
  const accounts = [
    `SELECT app.workspace_accounts(${ws}) AS id`,
    ...(roleId === undefined
      ? []
      : [
          `SELECT user_id FROM workspace_member WHERE workspace_id = ${ws} AND role_id = ${arg(roleId)}::uuid`,
        ]),
    ...(groupId === undefined
      ? []
      : [
          `SELECT user_id FROM account_group_member WHERE workspace_id = ${ws} AND group_id = ${arg(groupId)}::uuid`,
        ]),
  ].join(" INTERSECT ");
  const pool: Pool = {
    workspaceIds: [workspaceId],
    accounts,
    email: "all",
    withLocked: true,
  };
  // The total stands in a row of its own when the page is empty.
  const { rows } = await client.query<
    { total: number } & (
      (WorkspaceMember & { rank: number; sort: string }) | { userId: null }
    )
  >(
    `WITH ${foundSql(pool, { text }, arg)}
     SELECT t.total, s.*
       FROM (SELECT count(*)::integer AS total FROM found) t
       LEFT JOIN (
         SELECT p.id AS "userId", p.name, p.email, m.role_id AS "roleId", r.name AS "roleName",
                app.role_has_permission(m.role_id, 'places.manage') AS "isOwner",
                app.may_change_holder(m.workspace_id, m.role_id) AS "canChange",
                ${groupsSql("p.id", `ARRAY[${ws}]`)} AS groups, p.rank, p.sort
           FROM (${afterSql(after, arg)} LIMIT ${arg(limit + 1)}) p
           JOIN workspace_member m ON m.workspace_id = ${ws} AND m.user_id = p.id
           JOIN role r ON r.id = m.role_id) s ON true
      ORDER BY s.rank, s.sort, s."userId"`,
    values,
  );
  const members = rows.flatMap((row) => (row.userId === null ? [] : [row]));
  const last = members.length > limit ? members[limit - 1] : undefined;
  return {
    members: members.slice(0, limit).map((row) => ({
      userId: row.userId,
      name: row.name,
      email: row.email,
      roleId: row.roleId,
      roleName: row.roleName,
      isOwner: row.isOwner,
      canChange: row.canChange,
      groups: row.groups,
    })),
    next: last ? { rank: last.rank, name: last.sort, id: last.userId } : null,
    total: rows[0]!.total,
  };
}

/** The role of a member now, null for whoever is none. */
export async function getMemberRole(
  headers: Headers,
  workspaceId: string,
  userId: string,
): Promise<{ status: "ok"; roleId: string | null } | { status: Denied }> {
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  if (!check.ok) return { status: check.reason };
  if (!UUID.test(userId)) return { status: "ok", roleId: null };
  const { rows } = await withActingAccount(
    accountActor(check.session.user.id),
    (client) =>
      client.query<{ roleId: string }>(
        `SELECT role_id AS "roleId" FROM workspace_member WHERE workspace_id = $1 AND user_id = $2`,
        [workspaceId, userId],
      ),
  );
  return { status: "ok", roleId: rows[0]?.roleId ?? null };
}

export function addedMailText(
  workspaceName: string,
  roleName: string,
  url: string,
): Omit<Mail, "to"> {
  return {
    subject: "Qatlas One: Du wurdest einem Workspace hinzugefügt",
    text:
      `Du wurdest zum Workspace „${workspaceName}“ in Qatlas One hinzugefügt. Deine Rolle: ${roleName}.\n\n` +
      `Du findest ihn nach der Anmeldung auf der Startseite: ${url}`,
  };
}

export type AddMemberResult = AddedMember | InvitationLimited;

type AddedMember =
  | { status: "added"; email: string; mailed: boolean }
  | { status: "invited"; email: string; replaced: boolean }
  | { status: Denied }
  | {
      status:
        | "invalid_email"
        | "invalid_role"
        | "role_not_assignable"
        | "owner_only"
        | "already_member"
        | "account_exists"
        | "mail_failed";
    };

/**
 * Adds an address to the workspace. An existing account (with or without password) becomes a
 * member at once and gets a mail. An unknown address gets an invitation carrying workspace and
 * role; the membership arises when it is accepted. fromPrivate: the invitation is for something in a
 * personal area, so the audit log says nothing of it.
 */
export async function addMember(
  headers: Headers,
  workspaceId: string,
  input: { email: string; roleId: string; name?: string },
  deliver: (mail: Mail) => Promise<void> = sendMail,
  fromPrivate = false,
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

  return withInvitationMail(
    workspaceId,
    () =>
      addOrInvite(
        actor,
        workspaceId,
        { ...input, email, fromPrivate },
        deliver,
      ),
    (result) =>
      result.status === "invited" ||
      (result.status === "added" && result.mailed),
  );
}

async function addOrInvite(
  actor: string,
  workspaceId: string,
  {
    email,
    fromPrivate,
    ...input
  }: { email: string; roleId: string; name?: string; fromPrivate: boolean },
  deliver: (mail: Mail) => Promise<void>,
): Promise<AddedMember> {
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
      const role = await client.query<{ name: string; assignable: boolean }>(
        "SELECT name, app.may_assign_role($2, id) AS assignable FROM role WHERE id = $1 AND level = 'workspace' AND (workspace_id IS NULL OR workspace_id = $2)",
        [input.roleId, workspaceId],
      );
      if (!role.rows[0]) return { status: "invalid_role" as const };
      if (!role.rows[0].assignable) {
        return { status: "role_not_assignable" as const };
      }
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
      if (!userId) {
        const open = await client.query<{ changeable: boolean }>(
          `SELECT app.may_change_holder(workspace_id, role_id) AS changeable FROM invitation
            WHERE email = $1 AND workspace_id = $2 AND accepted_at IS NULL`,
          [email, workspaceId],
        );
        return open.rows[0]?.changeable === false
          ? { status: "owner_only" as const }
          : { status: "unknown" as const, workspaceName };
      }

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
          fromPrivate,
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

type OpenWorkspaceInvitation = {
  email: string;
  name: string | null;
  roleId: string;
  changeable: boolean;
};

// app.invitation has no row level security: the permission check and the workspace filter are it.
async function withOpenInvitation<Result>(
  headers: Headers,
  workspaceId: string,
  invitationId: string,
  use: (
    invitation: OpenWorkspaceInvitation,
    client: PoolClient,
  ) => Promise<Result>,
): Promise<Result | { status: Denied | "unknown_invitation" }> {
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  if (!check.ok) return { status: check.reason };
  if (!UUID.test(invitationId)) return { status: "unknown_invitation" };
  return withActingAccount<
    Result | { status: "forbidden" | "unknown_invitation" }
  >(accountActor(check.session.user.id), async (client) => {
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "members.manage",
      ))
    ) {
      return { status: "forbidden" };
    }
    const { rows } = await client.query<OpenWorkspaceInvitation>(
      `SELECT email, name, role_id AS "roleId",
                app.may_change_holder(workspace_id, role_id) AS changeable
           FROM invitation
          WHERE id = $1 AND workspace_id = $2 AND accepted_at IS NULL
            FOR UPDATE`,
      [invitationId, workspaceId],
    );
    return rows[0] ? use(rows[0], client) : { status: "unknown_invitation" };
  });
}

export type RevokeInvitationResult = {
  status: "revoked" | "owner_only" | "unknown_invitation" | Denied;
};

/** Withdraws an open invitation: its link stops working. */
export function revokeInvitation(
  headers: Headers,
  workspaceId: string,
  invitationId: string,
): Promise<RevokeInvitationResult> {
  return withOpenInvitation(
    headers,
    workspaceId,
    invitationId,
    async ({ changeable }, client): Promise<RevokeInvitationResult> => {
      if (!changeable) return { status: "owner_only" };
      await client.query("DELETE FROM invitation WHERE id = $1", [
        invitationId,
      ]);
      return { status: "revoked" };
    },
  );
}

/** Sends an open invitation anew, with the same name and role. The older link stops working. */
export async function resendInvitation(
  headers: Headers,
  workspaceId: string,
  invitationId: string,
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<AddMemberResult | { status: "unknown_invitation" }> {
  const found = await withOpenInvitation(
    headers,
    workspaceId,
    invitationId,
    async ({ email, name, roleId }) => ({
      status: "found" as const,
      input: { email, roleId, name: name ?? undefined },
    }),
  );
  if (found.status !== "found") return found;
  // All rules of inviting apply again, the limit of mails included.
  return addMember(headers, workspaceId, found.input, deliver);
}

export type ChangeMemberResult =
  | { status: "changed" | "removed" }
  | { status: Denied }
  | {
      status:
        | "invalid_role"
        | "role_not_assignable"
        | "owner_only"
        | "unknown_member"
        | "last_owner"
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
    // Lower case, as the database builds the same key from the uuid.
    `workspace-members:${workspaceId.toLowerCase()}`,
  ]);
}

/**
 * Whether the workspace would be left without anyone who may manage members. "Last admin" means
 * the last holder of members.manage, not a role: a custom role with that permission counts, a
 * role merely named admin does not. A locked account does not count either.
 */
async function leavesNoManager(
  client: {
    query: <R>(text: string, values: unknown[]) => Promise<{ rows: R[] }>;
  },
  workspaceId: string,
  userId: string,
  newRoleId: string | null,
): Promise<boolean> {
  const others = await client.query<{ remain: boolean }>(
    "SELECT app.workspace_has_other_manager($1, $2) AS remain",
    [workspaceId, userId],
  );
  if (others.rows[0]!.remain) return false;
  if (!newRoleId) return true;
  const keeps = await client.query<{ ok: boolean }>(
    "SELECT app.role_has_permission($1, 'members.manage') AS ok",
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
        const role = await client.query<{ assignable: boolean }>(
          "SELECT app.may_assign_role($2, id) AS assignable FROM role WHERE id = $1 AND level = 'workspace' AND (workspace_id IS NULL OR workspace_id = $2)",
          [roleId, workspaceId],
        );
        if (!role.rows[0]) return { status: "invalid_role" as const };
        if (!role.rows[0].assignable) {
          return { status: "role_not_assignable" as const };
        }
      }
      const found = await client.query<{
        changeable: boolean;
        lastOwner: boolean;
      }>(
        `SELECT app.may_change_holder(workspace_id, role_id) AS changeable,
                app.role_has_permission(role_id, 'places.manage')
                  AND app.role_has_permission($3, 'places.manage') IS NOT TRUE
                  AND NOT app.workspace_has_other_owner(workspace_id, user_id) AS "lastOwner"
           FROM workspace_member
          WHERE workspace_id = $1 AND user_id = $2 AND NOT app.is_agent_account(user_id)`,
        [workspaceId, userId, roleId],
      );
      const member = found.rows[0];
      if (!member) return { status: "unknown_member" as const };
      if (!member.changeable) return { status: "owner_only" as const };
      if (member.lastOwner) return { status: "last_owner" as const };
      if (await leavesNoManager(client, workspaceId, userId, roleId)) {
        return { status: "last_admin" as const };
      }
      if (roleId === null) {
        await client.query("SELECT app.lock_managed_places($1, $2)", [
          userId,
          workspaceId,
        ]);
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
    // Ending the membership would end those in its places as well.
    if (isLastManagerError(error)) {
      return { status: "last_project_manager" as const };
    }
    throw error;
  });
}
