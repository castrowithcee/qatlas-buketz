import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { lockPlace } from "@/lib/places";
import {
  isShareRole,
  lockManagedPage,
  selectManagedPage,
  selectShareRoles,
  selectShares,
  UUID,
  type ManagedPage,
  type ManageRefusal,
  type PageShare,
  type ShareRole,
} from "./shared";

/**
 * Shares of single pages. Who holds one reads or edits the page, on request with everything below it,
 * and is nobody of its place. Everything here needs project.manage in the place and a person, never a
 * token. The database ends a share with the page, with its going to another place, with the
 * membership in the workspace and with the group.
 */

export type ListPageSharesResult =
  | {
      status: "ok";
      /**
       * Those of the page first, then those of the pages above that are for their subpages too: their
       * `page` is another one. An open invitation is a share as well.
       */
      shares: PageShare[];
      /** What a share can give, the role with the fewest permissions first. */
      roles: ShareRole[];
      /** False in a personal area, which is shared with people only. */
      takesGroups: boolean;
      /** Whether the actor may invite an address that is not in the workspace yet. */
      canInvite: boolean;
    }
  | ManageRefusal;

export function listPageShares(
  actor: Actor,
  pageId: string,
): Promise<ListPageSharesResult> {
  return withActingAccount(actor, async (client) => {
    const page = await selectManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    const above = await client.query<{ id: string }>(
      `WITH RECURSIVE above (id, depth) AS (
         SELECT p.parent_id, 1 FROM page p WHERE p.id = $1
         UNION ALL
         SELECT p.parent_id, a.depth + 1 FROM above a JOIN page p ON p.id = a.id
       )
       SELECT id FROM above WHERE id IS NOT NULL ORDER BY depth`,
      [page.id],
    );
    const inherited = await selectShares(
      client,
      "s.page_id = ANY ($1::uuid[]) AND s.subpages",
      [above.rows.map(({ id }) => id)],
    );
    return {
      status: "ok" as const,
      shares: [
        ...(await selectShares(client, "s.page_id = $1", [page.id])),
        ...above.rows.flatMap(({ id }) =>
          inherited.filter((share) => share.page.id === id),
        ),
      ],
      roles: await selectShareRoles(client),
      takesGroups: await takesGroups(client, page.placeId),
      canInvite: await clientHasWorkspacePermission(
        client,
        page.workspaceId,
        "members.manage",
      ),
    };
  });
}

export async function takesGroups(
  client: PoolClient,
  placeId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ allowed: boolean }>(
    "SELECT app.may_share_with_groups($1) AS allowed",
    [placeId],
  );
  return rows[0]!.allowed;
}

export type ShareInput = { roleId: string; subpages: boolean };
type HolderColumn = "user_id" | "group_id" | "invitation_id";

/** Null when the page is already shared with that one. Needs lockManagedPage and a checked role. */
export async function insertShare(
  client: PoolClient,
  actor: Actor,
  page: ManagedPage,
  holder: { column: HolderColumn; id: string },
  { roleId, subpages }: ShareInput,
): Promise<PageShare | null> {
  const id = randomUUID();
  const inserted = await client.query(
    `INSERT INTO page_share (id, page_id, place_id, workspace_id, ${holder.column}, role_id, subpages, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
    [
      id,
      page.id,
      page.placeId,
      page.workspaceId,
      holder.id,
      roleId,
      subpages,
      actor.accountId,
    ],
  );
  if (inserted.rowCount === 0) return null;
  return (await selectShares(client, "s.id = $1", [id]))[0]!;
}

export type SharePageResult =
  | { status: "shared"; share: PageShare }
  | ManageRefusal
  | {
      status:
        | "invalid_role"
        | "already_shared"
        /** Nobody shares with themselves, they manage the place. */
        | "own_account"
        | "not_workspace_member"
        | "unknown_group"
        /** In a personal area. */
        | "takes_no_groups";
    };

/** Shares the page with a member of the workspace. */
export function sharePageWithAccount(
  actor: Actor,
  pageId: string,
  accountId: string,
  input: ShareInput,
): Promise<SharePageResult> {
  return withActingAccount<SharePageResult>(actor, async (client) => {
    const page = await lockManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    if (!(await isShareRole(client, input.roleId))) {
      return { status: "invalid_role" };
    }
    if (accountId.toLowerCase() === actor.accountId.toLowerCase()) {
      return { status: "own_account" };
    }
    const member = UUID.test(accountId)
      ? await client.query(
          "SELECT 1 FROM workspace_member WHERE workspace_id = $1 AND user_id = $2",
          [page.workspaceId, accountId],
        )
      : null;
    if (!member?.rows.length) return { status: "not_workspace_member" };
    const holder = { column: "user_id" as const, id: accountId };
    const share = await insertShare(client, actor, page, holder, input);
    return share ? { status: "shared", share } : { status: "already_shared" };
  });
}

/** Shares the page with everybody in a group, as long as they are in it. */
export function sharePageWithGroup(
  actor: Actor,
  pageId: string,
  groupId: string,
  input: ShareInput,
): Promise<SharePageResult> {
  return withActingAccount<SharePageResult>(actor, async (client) => {
    if (UUID.test(groupId)) {
      await client.query("SELECT app.lock_group($1)", [groupId]);
    }
    const page = await lockManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    if (!(await takesGroups(client, page.placeId))) {
      return { status: "takes_no_groups" };
    }
    if (!(await isShareRole(client, input.roleId))) {
      return { status: "invalid_role" };
    }
    const group = UUID.test(groupId)
      ? await client.query(
          "SELECT 1 FROM account_group WHERE workspace_id = $1 AND id = $2",
          [page.workspaceId, groupId],
        )
      : null;
    if (!group?.rows.length) return { status: "unknown_group" };
    const holder = { column: "group_id" as const, id: groupId };
    const share = await insertShare(client, actor, page, holder, input);
    return share ? { status: "shared", share } : { status: "already_shared" };
  });
}

export type ChangeShareResult =
  | { status: "changed"; share: PageShare }
  | { status: "not_found" | "invalid_role" }
  | VersionConflict;

/** Gives another role or changes whether the pages below belong to it. What is not given stays. */
export function changeShare(
  actor: Actor,
  shareId: string,
  change: { version: number } & Partial<ShareInput>,
): Promise<ChangeShareResult> {
  return withShare<ChangeShareResult>(
    actor,
    shareId,
    change.version,
    async (client) => {
      const { roleId, subpages } = change;
      if (roleId !== undefined && !(await isShareRole(client, roleId))) {
        return { status: "invalid_role" };
      }
      await client.query(
        `UPDATE page_share SET role_id = COALESCE($2::uuid, role_id),
                               subpages = COALESCE($3::boolean, subpages) WHERE id = $1`,
        [shareId, roleId ?? null, subpages ?? null],
      );
      const [share] = await selectShares(client, "s.id = $1", [shareId]);
      return { status: "changed", share: share! };
    },
  );
}

export type EndShareResult =
  { status: "ended" } | { status: "not_found" } | VersionConflict;

/**
 * Takes the page back at once, also from who has it open. An invitation that was issued for shares
 * alone is withdrawn with the last of them.
 */
export function endShare(
  actor: Actor,
  shareId: string,
  version: number,
): Promise<EndShareResult> {
  return withShare<EndShareResult>(actor, shareId, version, async (client) => {
    await client.query("DELETE FROM page_share WHERE id = $1", [shareId]);
    return { status: "ended" };
  });
}

/** Runs change on a share of a place that the actor manages, after its locks and the version. */
function withShare<Result>(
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
        `SELECT place_id AS "placeId" FROM page_share WHERE id = $1`,
        [shareId],
      );
      if (!found.rows[0]) return { status: "not_found" };
      await lockPlace(client, found.rows[0].placeId);
      const { rows } = await client.query<{ version: number }>(
        "SELECT version FROM page_share WHERE id = $1 FOR UPDATE",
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
