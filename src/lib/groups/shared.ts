import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";

/** What the files of this module share. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Group = {
  id: string;
  workspaceId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  memberCount: number;
  version: number;
};

/** Why the actor may not change the groups of the workspace, null when it may. */
export async function groupAdministrationDenied(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "members.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}

export const GROUP_COLUMNS = `g.id, g.workspace_id AS "workspaceId", g.name, g.description, g.version,
       (SELECT count(*)::integer FROM account_group_member m WHERE m.group_id = g.id) AS "memberCount"`;

/** The group, when it is one of the workspace that the acting account sees. */
export async function selectGroup(
  client: PoolClient,
  workspaceId: string,
  groupId: string,
): Promise<Group | null> {
  if (!UUID.test(workspaceId) || !UUID.test(groupId)) return null;
  const { rows } = await client.query<Group>(
    `SELECT ${GROUP_COLUMNS} FROM account_group g WHERE g.workspace_id = $1 AND g.id = $2`,
    [workspaceId, groupId],
  );
  return rows[0] ?? null;
}

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type GroupCursor = { name: string; id: string };

/** Cuts the extra row off and takes the sort name out of the items. */
export function pageOf<Row extends { id: string; sortName: string }>(
  rows: Row[],
  limit: number | null,
): { items: Omit<Row, "sortName">[]; next: GroupCursor | null } {
  const page = limit === null ? rows : rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => {
      const item: Omit<Row, "sortName"> & { sortName?: string } = { ...row };
      delete item.sortName;
      return item;
    }),
    next:
      rows.length > page.length && last
        ? { name: last.sortName, id: last.id }
        : null,
  };
}

/**
 * Serializes changes to a group, its members and its roles. Comes before every other lock but that
 * of the workspace, also before the one of a place.
 */
export async function lockGroup(
  client: Pick<PoolClient, "query">,
  groupId: string,
): Promise<void> {
  await client.query("SELECT app.lock_group($1)", [groupId]);
}
