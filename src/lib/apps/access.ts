import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { lockBase, UUID, type LockRefused } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { sendMail, type Mail } from "@/lib/mail";
import {
  clientHasPlacePermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import { EMAIL_SQL, EXTERNAL_SQL, lockPlace } from "@/lib/places";
import type { ShareHolder } from "@/lib/shares";
import {
  bindInvitation,
  bringGuest,
  selectMember,
  selectPending,
  type BringGuestResult,
  type PendingInvitation,
} from "@/lib/workspaces/guests";
import type { AppLevel } from "./levels";
import { selectApp } from "./read";

/**
 * Who may use an app without a role in its base. Everything here needs project.manage in the base and a person, never
 * a token. A grant lasts at most as long as the app, the membership in the workspace and the group, and rests while
 * the app is in the trash or not published. What it opens, the database judges alone, see app.app_access.
 */

export type AppGrant = {
  /** What visibleTo in the document of the app names. */
  id: string;
  version: number;
  level: AppLevel;
  holder: ShareHolder;
};

/** Sort key of the last grant of a page: kind of the holder, then name, then id. */
export type AppGrantCursor = { rank: number; name: string; id: string };
type Row = AppGrant & { rank: number; name: string };

/** People, groups and invitations, each by name. */
const GRANTS = `SELECT g.id, g.app_id AS "appId", g.version, g.level,
         CASE WHEN g.user_id IS NOT NULL THEN 1 WHEN g.group_id IS NOT NULL THEN 2 ELSE 3 END AS rank,
         COALESCE(lower(COALESCE(u.name, gr.name, i.email)), '') AS name,
         CASE
           WHEN g.user_id IS NOT NULL THEN json_build_object(
             'kind', 'account', 'id', u.id, 'name', u.name, 'email', ${EMAIL_SQL("g.workspace_id")}, 'external', ${EXTERNAL_SQL})
           WHEN g.group_id IS NOT NULL THEN json_build_object(
             'kind', 'group', 'id', g.group_id, 'name', gr.name, 'memberCount',
             CASE WHEN gr.id IS NOT NULL THEN
               (SELECT count(*)::integer FROM account_group_member gm WHERE gm.group_id = gr.id) END)
           ELSE json_build_object(
             'kind', 'invitation', 'email', i.email, 'expiresAt', i.expires_at, 'expired', i.expires_at <= now())
         END AS holder
    FROM base_app_access g
    LEFT JOIN auth_user u ON u.id = g.user_id
    LEFT JOIN workspace_member wm ON wm.workspace_id = g.workspace_id AND wm.user_id = g.user_id
    LEFT JOIN account_group gr ON gr.id = g.group_id
    LEFT JOIN invitation i ON i.id = g.invitation_id`;

const toGrant = ({ id, version, level, holder }: Row): AppGrant => ({
  id,
  version,
  level,
  holder,
});

async function selectGrant(
  client: PoolClient,
  appId: string,
  grantId: string,
): Promise<AppGrant> {
  const { rows } = await client.query<Row>(
    `${GRANTS} WHERE g.app_id = $1 AND g.id = $2`,
    [appId, grantId],
  );
  return toGrant(rows[0]!);
}

export type ManagedApp = { status: "ok"; workspaceId: string; id: string };
export type NotManaged = { status: "not_found" | "forbidden" };

/** The app, if the actor may tell and change who uses it. Others hear the same of every app. */
export async function selectManaged(
  client: PoolClient,
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<ManagedApp | NotManaged> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  if (actor.tokenId !== undefined || !(await may("project.manage"))) {
    return { status: "forbidden" };
  }
  if (!UUID.test(appId)) return { status: "not_found" };
  const { rows } = await client.query<Omit<ManagedApp, "status">>(
    `SELECT id, workspace_id AS "workspaceId" FROM base_app
      WHERE id = $1 AND base_id = $2 AND deleted_at IS NULL`,
    [appId, baseId],
  );
  return rows[0] ? { status: "ok", ...rows[0] } : { status: "not_found" };
}

/**
 * The same until the transaction ends, in a base that is not archived. Whoever also takes the lock of a group takes
 * that one first.
 */
export async function lockManaged(
  client: PoolClient,
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<ManagedApp | LockRefused> {
  const found = await selectManaged(client, actor, baseId, appId);
  if (found.status !== "ok") return found;
  await lockPlace(client, baseId);
  const base = await lockBase(client, baseId, "FOR SHARE");
  if (base.status !== "ok") return base;
  const app = await selectApp(client, baseId, appId);
  return app ? found : { status: "not_found" };
}

/** Every grant of the app in the order of its list. The caller has checked that the actor manages it. */
export async function selectAllGrants(
  client: PoolClient,
  appId: string,
): Promise<AppGrant[]> {
  const { rows } = await client.query<Row>(
    `SELECT * FROM (${GRANTS} WHERE g.app_id = $1) x ORDER BY x.rank, x.name, x.id`,
    [appId],
  );
  return rows.map(toGrant);
}

/** The grants of an app, open invitations among them. */
export function listAppGrants(
  actor: Actor,
  baseId: string,
  appId: string,
  input: { limit: number; after: AppGrantCursor | null },
): Promise<
  { status: "ok"; items: AppGrant[]; next: AppGrantCursor | null } | NotManaged
> {
  const { limit, after } = input;
  return withActingAccount(actor, async (client) => {
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Row>(
      `SELECT * FROM (${GRANTS} WHERE g.app_id = $1) x
        WHERE $2::integer IS NULL OR (x.rank, x.name, x.id) > ($2::integer, $3::text, $4::uuid)
        ORDER BY x.rank, x.name, x.id LIMIT $5`,
      [
        app.id,
        after?.rank ?? null,
        after?.name ?? null,
        after?.id ?? null,
        limit + 1,
      ],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      status: "ok" as const,
      items: page.map(toGrant),
      next:
        last && rows.length > limit
          ? { rank: last.rank, name: last.name, id: last.id }
          : null,
    };
  });
}

/**
 * Of each app that anybody has access to the first holders, in the order of its list, and how many there are. None at
 * all for whoever may not know them.
 */
export async function selectFirstHolders(
  client: PoolClient,
  appIds: string[],
  first: number,
): Promise<{ appId: string; holders: ShareHolder[]; count: number }[]> {
  const { rows } = await client.query<{
    appId: string;
    holders: ShareHolder[];
    count: number;
  }>(
    `SELECT x."appId", json_agg(x.holder ORDER BY x.n) FILTER (WHERE x.n <= $2) AS holders, count(*)::integer AS count
       FROM (SELECT y.*, row_number() OVER (PARTITION BY y."appId" ORDER BY y.rank, y.name, y.id) AS n
               FROM (${GRANTS} WHERE g.app_id = ANY ($1::uuid[])) y) x
      GROUP BY x."appId"`,
    [appIds, first],
  );
  return rows;
}

async function takesGroups(
  client: PoolClient,
  baseId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ takes: boolean }>(
    "SELECT app.may_share_with_groups($1) AS takes",
    [baseId],
  );
  return rows[0]!.takes;
}

export type AppAccessChoices = {
  /** False in a personal area, which is for single people. */
  takesGroups: boolean;
  /** Those without access, by name. */
  groups: { id: string; name: string }[];
  /** Whether the actor may bring an address into the workspace that is not in it. */
  canInvite: boolean;
};

/** Whom the actor can give access to the app. */
export function getAppAccessChoices(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<({ status: "ok" } & AppAccessChoices) | NotManaged> {
  return withActingAccount(actor, async (client) => {
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    const takes = await takesGroups(client, baseId);
    const { rows: groups } = takes
      ? await client.query<{ id: string; name: string }>(
          `SELECT gr.id, gr.name FROM account_group gr
            WHERE gr.workspace_id = $1
              AND NOT EXISTS (SELECT 1 FROM base_app_access g WHERE g.app_id = $2 AND g.group_id = gr.id)
            ORDER BY lower(gr.name), gr.id`,
          [app.workspaceId, app.id],
        )
      : { rows: [] };
    return {
      status: "ok" as const,
      takesGroups: takes,
      groups,
      canInvite: await clientHasWorkspacePermission(
        client,
        app.workspaceId,
        "members.manage",
      ),
    };
  });
}

/** What prepareAppGuest has found or made for an address. */
export type PreparedGuest =
  { accountId: string } | { email: string; previous: PendingInvitation | null };
export type AppGrantHolder =
  { accountId: string } | { groupId: string } | { guest: PreparedGuest };

export type GiveAppAccessResult =
  /** Waiting for an invitation when the holder is one. */
  | { status: "granted"; grant: AppGrant }
  | LockRefused
  | {
      status:
        | "already_granted"
        | "not_workspace_member"
        | "unknown_group"
        /** The base is in a personal area. */
        | "takes_no_groups";
    };

/**
 * Gives a member or a group of the workspace access to the app, or the address that prepareAppGuest has brought. Who
 * manages the base may be named too: also they change something through the app only with a grant.
 */
export function giveAppAccess(
  actor: Actor,
  baseId: string,
  appId: string,
  { holder, level }: { holder: AppGrantHolder; level: AppLevel },
): Promise<GiveAppAccessResult> {
  return withActingAccount<GiveAppAccessResult>(actor, async (client) => {
    if ("groupId" in holder && UUID.test(holder.groupId)) {
      await client.query("SELECT app.lock_group($1)", [holder.groupId]);
    }
    const app = await lockManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    const { workspaceId } = app;
    const insert = async (
      column: "user_id" | "group_id" | "invitation_id",
      holderId: string,
    ): Promise<GiveAppAccessResult> => {
      const id = randomUUID();
      const { rowCount } = await client.query(
        `INSERT INTO base_app_access (id, workspace_id, base_id, app_id, ${column}, level, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [id, workspaceId, baseId, app.id, holderId, level, actor.accountId],
      );
      return rowCount
        ? { status: "granted", grant: await selectGrant(client, app.id, id) }
        : { status: "already_granted" };
    };

    if ("groupId" in holder) {
      if (!(await takesGroups(client, baseId))) {
        return { status: "takes_no_groups" };
      }
      const { rows } = UUID.test(holder.groupId)
        ? await client.query(
            "SELECT 1 FROM account_group WHERE workspace_id = $1 AND id = $2",
            [workspaceId, holder.groupId],
          )
        : { rows: [] };
      return rows.length > 0
        ? insert("group_id", holder.groupId)
        : { status: "unknown_group" };
    }

    const guest = "guest" in holder ? holder.guest : holder;
    if ("accountId" in guest) {
      const { rows } = UUID.test(guest.accountId)
        ? await client.query(
            "SELECT 1 FROM workspace_member WHERE workspace_id = $1 AND user_id = $2 AND NOT app.is_agent_account(user_id)",
            [workspaceId, guest.accountId],
          )
        : { rows: [] };
      return rows.length > 0
        ? insert("user_id", guest.accountId)
        : { status: "not_workspace_member" };
    }

    const invitation = await selectPending(client, workspaceId, guest.email);
    // Accepted or withdrawn in the meantime.
    if (!invitation) return { status: "not_workspace_member" };
    const result = await insert("invitation_id", invitation.id);
    if (result.status === "already_granted" && guest.previous?.open)
      return result;
    await bindInvitation(client, invitation.id, guest.previous);
    if (result.status !== "already_granted") return result;
    // It waited for an invitation that had expired and was sent anew.
    const { rows } = await client.query<{ id: string }>(
      `UPDATE base_app_access SET level = $3 WHERE app_id = $1 AND invitation_id = $2 RETURNING id`,
      [app.id, invitation.id, level],
    );
    const grant = await selectGrant(client, app.id, rows[0]!.id);
    return { status: "granted", grant };
  });
}

export type PrepareAppGuestResult =
  | { status: "prepared"; guest: PreparedGuest }
  | LockRefused
  | Exclude<BringGuestResult, { status: "member" | "invited" }>;

/**
 * Finds the account of an address in the workspace, or brings it there as a guest: an existing account at once, an
 * unknown one by an invitation. Only that needs members.manage and a confirmed TOTP. Neither the mail nor the
 * invitations of the workspace name the app or its base. It sends a mail, so it never runs in a transaction.
 */
export async function prepareAppGuest(
  headers: Headers,
  actor: Actor,
  baseId: string,
  appId: string,
  input: { email: string; name?: string },
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<PrepareAppGuestResult> {
  const email = normalizeEmail(input.email);
  const app = await withActingAccount(actor, async (client) => {
    const found = await lockManaged(client, actor, baseId, appId);
    if (found.status !== "ok") return found;
    if (!email) return { status: "invalid_email" as const };
    const { workspaceId } = found;
    return {
      ...found,
      email,
      accountId: await selectMember(client, workspaceId, email),
    };
  });
  if (app.status !== "ok") return app;
  const { accountId } = app;
  if (accountId) return { status: "prepared", guest: { accountId } };
  const brought = await bringGuest(
    headers,
    actor,
    app.workspaceId,
    { email: app.email, name: input.name, placeId: baseId },
    deliver,
  );
  switch (brought.status) {
    case "member":
      return { status: "prepared", guest: { accountId: brought.accountId } };
    case "invited": {
      const { previous } = brought;
      return { status: "prepared", guest: { email: app.email, previous } };
    }
    default:
      return brought;
  }
}

/** Runs change on a grant of the app in the version that the actor knows. */
async function withGrant<Result>(
  client: PoolClient,
  app: ManagedApp,
  grantId: string,
  version: number,
  change: () => Promise<Result>,
): Promise<Result | { status: "not_found" } | VersionConflict> {
  const { rows } = UUID.test(grantId)
    ? await client.query<{ version: number }>(
        "SELECT version FROM base_app_access WHERE id = $1 AND app_id = $2 FOR UPDATE",
        [grantId, app.id],
      )
    : { rows: [] };
  if (!rows[0]) return { status: "not_found" };
  return rows[0].version === version
    ? change()
    : { status: "version_conflict", currentVersion: rows[0].version };
}

export type ChangeAppAccessResult =
  { status: "changed"; grant: AppGrant } | LockRefused | VersionConflict;

export function changeAppAccess(
  actor: Actor,
  baseId: string,
  appId: string,
  grantId: string,
  { version, level }: { version: number; level: AppLevel },
): Promise<ChangeAppAccessResult> {
  return withActingAccount<ChangeAppAccessResult>(actor, async (client) => {
    const app = await lockManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    return withGrant(client, app, grantId, version, async () => {
      await client.query(
        "UPDATE base_app_access SET level = $2 WHERE id = $1",
        [grantId, level],
      );
      const grant = await selectGrant(client, app.id, grantId);
      return { status: "changed" as const, grant };
    });
  });
}

export type EndAppAccessResult =
  { status: "ended" } | NotManaged | VersionConflict;

/**
 * Takes the access at once, also in an archived base. An invitation that was issued for it alone is withdrawn with
 * the last of what waits for it.
 */
export function endAppAccess(
  actor: Actor,
  baseId: string,
  appId: string,
  grantId: string,
  version: number,
): Promise<EndAppAccessResult> {
  return withActingAccount<EndAppAccessResult>(actor, async (client) => {
    const found = await selectManaged(client, actor, baseId, appId);
    if (found.status !== "ok") return found;
    await lockPlace(client, baseId);
    // After the lock: a right that was taken meanwhile is gone here.
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    return withGrant(client, app, grantId, version, async () => {
      await client.query("DELETE FROM base_app_access WHERE id = $1", [
        grantId,
      ]);
      return { status: "ended" as const };
    });
  });
}
