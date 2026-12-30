import {
  checkInstanceAdmin,
  getSessionFor,
  type InstanceAdminCheck,
} from "@/lib/auth/access";
import { normalizeEmail } from "@/lib/auth/email";
import { accountActor, type Actor } from "@/lib/auth/actor";
import type { PoolClient } from "pg";
import { withActingAccount } from "@/lib/db";
import { instant } from "@/lib/tasks/sql";
import { hasBearerCredential } from "@/lib/tokens";
import { orderBegin } from "./begin";
import type { WorkspaceSet } from "./begin-rules";
import { normalizeWorkspaceName } from "./name";

export { beginWorkspace, getWorkspaceBegin } from "./begin";
export * from "./begin-rules";
export * from "./deletion";
export * from "./export";
export * from "./storage-limit";

/**
 * Workspace operations. Each one checks the caller itself and reaches the domain tables only
 * through withActingAccount, so row level security applies on top of these checks.
 */

type Denied = Exclude<InstanceAdminCheck, { ok: true }>["reason"];

export type WorkspaceSummary = { id: string; name: string };
export type OwnWorkspace = WorkspaceSummary & { canManageMembers: boolean };
/** With the version a rename is based on. */
export type ListedWorkspace = OwnWorkspace & { version: number };
export type WorkspaceOverview = WorkspaceSummary & {
  owners: { name: string; email: string }[];
  /** Every membership, those of guests and locked accounts too. */
  members: number;
  /** The sum that its owners see, null until one is calculated. */
  bytes: number | null;
  /** Null unless it is deleted. until: how long an owner can take it back. */
  deletion: { at: string; until: string } | null;
};

export type CreateWorkspaceResult =
  | { status: "created"; id: string; name: string; ownerEmail: string }
  | { status: Denied }
  | {
      status:
        "invalid_name" | "invalid_email" | "unknown_account" | "account_locked";
    };

/**
 * Creates a workspace and makes an existing account its first owner, in one transaction.
 * Instance admin with confirmed TOTP only. Naming a foreign account as owner is allowed on
 * purpose: accounts are global and the instance admin may already see them. set: what the worker then makes in the name
 * of the owner. Whoever creates the workspace learns no more of it.
 */
export async function createWorkspace(
  headers: Headers,
  input: { name: string; ownerEmail: string; set?: WorkspaceSet | null },
): Promise<CreateWorkspaceResult> {
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  const name = normalizeWorkspaceName(input.name);
  if (!name) return { status: "invalid_name" };
  const ownerEmail = normalizeEmail(input.ownerEmail);
  if (!ownerEmail) return { status: "invalid_email" };

  return withActingAccount(
    accountActor(check.session.user.id),
    async (client) => {
      // The lock on the row keeps the account from being locked before it is the owner.
      const account = await client.query<{ id: string; locked: boolean }>(
        "SELECT id, locked_at IS NOT NULL AS locked FROM auth_user WHERE email = $1 FOR SHARE",
        [ownerEmail],
      );
      const owner = account.rows[0];
      if (!owner) return { status: "unknown_account" as const };
      if (owner.locked) return { status: "account_locked" as const };

      const workspace = await client.query<{ id: string }>(
        "INSERT INTO workspace (name) VALUES ($1) RETURNING id",
        [name],
      );
      const id = workspace.rows[0]!.id;
      await client.query(
        `INSERT INTO workspace_member (workspace_id, user_id, role_id)
       VALUES ($1, $2, (SELECT id FROM role WHERE workspace_id IS NULL AND key = 'owner'))`,
        [id, owner.id],
      );
      if (input.set) await orderBegin(client, owner.id, id, input.set);
      return { status: "created" as const, id, name, ownerEmail };
    },
  );
}

type OwnWorkspaceRow = ListedWorkspace & { sortName: string };

async function selectOwnWorkspaces(
  client: PoolClient,
  accountId: string,
  after: WorkspacePageCursor | null,
  limit: number | null,
): Promise<OwnWorkspaceRow[]> {
  const result = await client.query<OwnWorkspaceRow>(
    `SELECT w.id, w.name, w.version, lower(w.name) AS "sortName",
            app.has_workspace_permission(w.id, 'members.manage') AS "canManageMembers"
       FROM workspace w
      WHERE EXISTS (SELECT 1 FROM workspace_member m
                     WHERE m.workspace_id = w.id AND m.user_id = $1)
        AND NOT app.is_workspace_deleted(w.id)
        AND ($2::text IS NULL OR (lower(w.name), w.id) > ($2::text, $3::uuid))
      ORDER BY lower(w.name), w.id
      LIMIT $4`,
    [accountId, after?.name ?? null, after?.id ?? null, limit],
  );
  return result.rows;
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
    const rows = await selectOwnWorkspaces(client, accountId, null, null);
    return rows.map(({ id, name, canManageMembers }) => ({
      id,
      name,
      canManageMembers,
    }));
  });
}

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type WorkspacePageCursor = { name: string; id: string };

export type WorkspacePage = {
  items: ListedWorkspace[];
  /** Where the next page starts; null on the last page. */
  next: WorkspacePageCursor | null;
};

/**
 * One page of the acting account's own workspaces (see listOwnWorkspaces for the filter), by
 * keyset: sorted by lower(name), id, starting after the cursor. The ordering is total, so pages
 * neither skip nor repeat entries.
 */
export function listWorkspacesPage(
  actor: Actor,
  input: { limit: number; after: WorkspacePageCursor | null },
): Promise<WorkspacePage> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const rows = await selectOwnWorkspaces(
      client,
      actor.accountId,
      input.after,
      input.limit + 1,
    );
    const more = rows.length > input.limit;
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ id, name, canManageMembers, version }) => ({
        id,
        name,
        canManageMembers,
        version,
      })),
      next: more && last ? { name: last.sortName, id: last.id } : null,
    };
  });
}

export type ListAllWorkspacesResult =
  | { status: "ok"; workspaces: WorkspaceOverview[] }
  | { status: Denied | "token_not_allowed" };

/**
 * Administration list for the instance admin in person: of every workspace its name, owners, number
 * of members, stored bytes and whether it is deleted, nothing else.
 */
export async function listAllWorkspaces(
  headers: Headers,
): Promise<ListAllWorkspacesResult> {
  if (hasBearerCredential(headers)) return { status: "token_not_allowed" };
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  return withActingAccount(
    accountActor(check.session.user.id),
    async (client) => {
      // Only owner memberships are joined, also for workspaces the instance admin belongs to.
      const result = await client.query<WorkspaceOverview>(
        `SELECT w.id, w.name,
              COALESCE(json_agg(json_build_object('name', u.name, 'email', u.email)
                                ORDER BY u.email) FILTER (WHERE u.id IS NOT NULL), '[]') AS owners,
              t.members, t.bytes::float8 AS bytes,
              (SELECT json_build_object('at', ${instant("d.deleted_at")},
                                        'until', ${instant("app.workspace_deletion_until(d.deleted_at)")})
                 FROM deleted_workspace d WHERE d.workspace_id = w.id) AS deletion
         FROM workspace w
         JOIN app.read_workspace_totals() t ON t.workspace_id = w.id
         LEFT JOIN (workspace_member m
                    JOIN role r ON r.id = m.role_id AND r.workspace_id IS NULL AND r.key = 'owner')
                ON m.workspace_id = w.id
         LEFT JOIN auth_user u ON u.id = m.user_id
        GROUP BY w.id, t.members, t.bytes
        ORDER BY lower(w.name), w.id`,
      );
      return { status: "ok" as const, workspaces: result.rows };
    },
  );
}
