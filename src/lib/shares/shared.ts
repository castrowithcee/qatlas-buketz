import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  clientHasPlacePermission,
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
  type ContentPlaceKind,
} from "@/lib/permissions";
import { EMAIL_SQL, EXTERNAL_SQL, lockPlace } from "@/lib/places";

/** What the files of this module share. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ShareRole = { id: string; name: string };

/** Whom a page is shared with. */
export type ShareHolder =
  | {
      kind: "account";
      id: string;
      name: string;
      /** Null for a guest of the workspace, who manages the place but learns no addresses. */
      email: string | null;
      /** Guest of the workspace. Display only. */
      external: boolean;
    }
  /** Name and number are null for a group that the actor does not see. */
  | {
      kind: "group";
      id: string;
      name: string | null;
      memberCount: number | null;
    }
  /** Becomes the account when the invitation is accepted. */
  | {
      kind: "invitation";
      email: string;
      expiresAt: string;
      expired: boolean;
    };

export type PageShare = {
  id: string;
  version: number;
  /** The page that is shared. */
  page: { id: string; title: string };
  holder: ShareHolder;
  role: ShareRole;
  /** Whether it is for everything below the page as well. */
  subpages: boolean;
};

const COLUMNS = `s.id, s.version, s.subpages,
  json_build_object('id', p.id, 'title', p.title) AS page,
  json_build_object('id', r.id, 'name', r.name) AS role,
  CASE
    WHEN s.user_id IS NOT NULL THEN json_build_object(
      'kind', 'account', 'id', u.id, 'name', u.name, 'email', ${EMAIL_SQL("s.workspace_id")}, 'external', ${EXTERNAL_SQL})
    WHEN s.group_id IS NOT NULL THEN json_build_object(
      'kind', 'group', 'id', s.group_id, 'name', g.name, 'memberCount',
      CASE WHEN g.id IS NOT NULL THEN
        (SELECT count(*)::integer FROM account_group_member gm WHERE gm.group_id = g.id) END)
    ELSE json_build_object(
      'kind', 'invitation', 'email', i.email, 'expiresAt', i.expires_at,
      'expired', i.expires_at <= now())
  END AS holder`;
const TABLES = `page_share s
  JOIN page p ON p.id = s.page_id
  JOIN role r ON r.id = s.role_id
  LEFT JOIN auth_user u ON u.id = s.user_id
  LEFT JOIN workspace_member wm ON wm.workspace_id = s.workspace_id AND wm.user_id = s.user_id
  LEFT JOIN account_group g ON g.id = s.group_id
  LEFT JOIN invitation i ON i.id = s.invitation_id`;
/** People, groups and invitations, each by name. */
const ORDER = `CASE WHEN s.user_id IS NOT NULL THEN 1 WHEN s.group_id IS NOT NULL THEN 2 ELSE 3 END,
  lower(COALESCE(u.name, g.name, i.email)), s.id`;

/** The shares that the condition on `s` names, as far as the actor manages their place. */
export async function selectShares(
  client: PoolClient,
  condition: string,
  values: unknown[],
): Promise<PageShare[]> {
  const { rows } = await client.query<PageShare>(
    `SELECT ${COLUMNS} FROM ${TABLES} WHERE ${condition} ORDER BY ${ORDER}`,
    values,
  );
  return rows;
}

/** SQL for the roles `r` that a share can have: the predefined ones of a place that do not manage. */
const SHARE_ROLE = `r.workspace_id IS NULL AND r.level = 'project'
  AND NOT app.role_has_permission(r.id, 'project.manage')`;

/** The one with the fewest permissions first. */
export async function selectShareRoles(
  client: PoolClient,
): Promise<ShareRole[]> {
  const { rows } = await client.query<ShareRole>(
    `SELECT r.id, r.name FROM role r WHERE ${SHARE_ROLE}
      ORDER BY (SELECT count(*) FROM role_permission rp WHERE rp.role_id = r.id), r.id`,
  );
  return rows;
}

export async function isShareRole(
  client: PoolClient,
  roleId: string,
): Promise<boolean> {
  if (!UUID.test(roleId)) return false;
  const { rows } = await client.query(
    `SELECT 1 FROM role r WHERE r.id = $1 AND ${SHARE_ROLE}`,
    [roleId],
  );
  return rows.length === 1;
}

export type ManagedPage = {
  status: "ok";
  id: string;
  placeId: string;
  workspaceId: string;
};
export type ManageRefusal = { status: "not_found" | "forbidden" };

/** The page, if the actor may share it: a person who manages its place. */
export async function selectManagedPage(
  client: PoolClient,
  actor: Actor,
  pageId: string,
): Promise<ManagedPage | ManageRefusal> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const { rows } = await client.query<
    Omit<ManagedPage, "status"> & { kind: ContentPlaceKind }
  >(
    `SELECT p.id, p.place_id AS "placeId", p.workspace_id AS "workspaceId", pl.kind
       FROM page p JOIN place pl ON pl.id = p.place_id WHERE p.id = $1`,
    [pageId],
  );
  if (!rows[0]) return { status: "not_found" };
  const { kind, ...page } = rows[0];
  const manages =
    actor.tokenId === undefined &&
    (await clientHasPlacePermission(
      client,
      kind,
      page.placeId,
      "project.manage",
    ));
  return manages ? { status: "ok", ...page } : { status: "forbidden" };
}

/**
 * The same, but until the transaction ends the page stays in its place and a revoked right is seen.
 * Whoever also takes the lock of a group takes that one first.
 */
export async function lockManagedPage(
  client: PoolClient,
  actor: Actor,
  pageId: string,
): Promise<ManagedPage | ManageRefusal> {
  const found = await selectManagedPage(client, actor, pageId);
  if (found.status !== "ok") return found;
  await lockPlace(client, found.placeId);
  await client.query("SELECT 1 FROM page WHERE id = $1 FOR KEY SHARE", [
    pageId,
  ]);
  const locked = await selectManagedPage(client, actor, pageId);
  // It has just gone to another place, whose lock nobody holds here.
  return locked.status === "ok" && locked.placeId !== found.placeId
    ? { status: "not_found" }
    : locked;
}

/** Runs change on a share of a place that the actor manages, after its locks and the version. */
export function withShare<Result>(
  table: "page_share" | "public_share" | "board_guest_link",
  actor: Actor,
  shareId: string,
  version: number,
  change: (client: PoolClient) => Promise<Result>,
): Promise<Result | { status: "not_found" } | VersionConflict> {
  if (!UUID.test(shareId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<Result | { status: "not_found" } | VersionConflict>(
    actor,
    async (client) => {
      // Row level security shows a share to nobody else, and to no token.
      const found = await client.query<{ placeId: string }>(
        `SELECT place_id AS "placeId" FROM ${table} WHERE id = $1`,
        [shareId],
      );
      if (!found.rows[0]) return { status: "not_found" };
      await lockPlace(client, found.rows[0].placeId);
      const { rows } = await client.query<{ version: number }>(
        `SELECT version FROM ${table} WHERE id = $1 FOR UPDATE`,
        [shareId],
      );
      if (!rows[0]) return { status: "not_found" };
      if (rows[0].version !== version) {
        return { status: "version_conflict", currentVersion: rows[0].version };
      }
      return change(client);
    },
  );
}

/** Like every administration of the workspace with a confirmed TOTP, here for owners alone. */
export async function ownerDenied(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "places.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}
