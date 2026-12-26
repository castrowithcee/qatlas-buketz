import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { lockPlace, type PlaceRole } from "@/lib/places";
import { OFFERED_ROLE_COLUMNS, OFFERED_ROLE_ORDER } from "@/lib/places/roles";
import type { GroupCandidate } from "./places";
import { UUID } from "./shared";

/**
 * The group responsible for a place: one of those with a role there. Its leads manage the place
 * (app.place_roles). The mark is part of that role and ends with it. Whoever creates a place names a
 * group of their own, afterwards a manager of the place names one, both in person, never by token.
 *
 * The modules of the kinds of place call these within their operations, because the responsible
 * group is read and changed as a part of the place.
 */

export type ResponsibleGroup = { id: string; name: string };

/** SQL of the responsible group of a place as JSON, null for none. The argument is an SQL expression. */
export const responsibleGroupSql = (place: string) =>
  `(SELECT json_build_object('id', g.id, 'name', g.name)
      FROM place_group pg JOIN account_group g ON g.id = pg.group_id
     WHERE pg.place_id = ${place} AND pg.responsible)`;

/** SQL condition of a list: no group asked for with null, or the one responsible for the place. */
export const isResponsibleSql = (place: string, group: string) =>
  `(${group}::uuid IS NULL OR EXISTS (
      SELECT 1 FROM place_group pg
       WHERE pg.place_id = ${place} AND pg.responsible AND pg.group_id = ${group}::uuid))`;

// A role of the workspace $1 for its places.
const PLACE_ROLE_SQL =
  "r.level = 'project' AND (r.workspace_id IS NULL OR r.workspace_id = $1)";
/** SQL: whether whoever creates a place can give the role "r" there, as its first manager. */
export const WITHIN_MANAGER_SQL = `NOT EXISTS (
  SELECT 1 FROM role_permission rp
   WHERE rp.role_id = r.id AND NOT app.role_has_permission(app.manager_role(), rp.permission))`;

/** The group for a new place, and the role that all its members get there. */
export type NewResponsibleGroup = { id: string; roleId: string };

export type NewResponsibleGroupRefusal =
  /** None of the actor's own groups in the workspace, whether it exists or not. */
  "unknown_group" | "invalid_role" | "role_not_assignable";

/**
 * Why the group cannot be named for a new place, null when it can. Call before the place is
 * created, it takes the locks of the group. A token is refused by the caller.
 */
export async function lockNewResponsibleGroup(
  client: PoolClient,
  workspaceId: string,
  group: NewResponsibleGroup,
): Promise<NewResponsibleGroupRefusal | null> {
  if (UUID.test(group.id)) {
    await client.query("SELECT app.lock_group_accounts($1)", [group.id]);
  }
  return checkNewResponsibleGroup(client, workspaceId, group);
}

/** The same without the locks: for a preview, and for a place that is there already. */
export async function checkNewResponsibleGroup(
  client: PoolClient,
  workspaceId: string,
  { id, roleId }: NewResponsibleGroup,
): Promise<NewResponsibleGroupRefusal | null> {
  if (!UUID.test(id)) return "unknown_group";
  const group = await client.query(
    "SELECT 1 FROM app.own_groups($1) WHERE id = $2",
    [workspaceId, id],
  );
  if (group.rowCount === 0) return "unknown_group";
  if (!UUID.test(roleId)) return "invalid_role";
  const role = await client.query<{ assignable: boolean }>(
    `SELECT ${WITHIN_MANAGER_SQL} AS assignable FROM role r WHERE r.id = $2 AND ${PLACE_ROLE_SQL}`,
    [workspaceId, roleId],
  );
  if (!role.rows[0]) return "invalid_role";
  return role.rows[0].assignable ? null : "role_not_assignable";
}

/** Gives the group its role in the new place. Call after its first manager is there. */
export async function addNewResponsibleGroup(
  client: PoolClient,
  placeId: string,
  { id, roleId }: NewResponsibleGroup,
): Promise<void> {
  await client.query(
    `INSERT INTO place_group (place_id, workspace_id, kind, group_id, role_id, responsible)
     SELECT p.id, p.workspace_id, p.kind, $2::uuid, $3::uuid, true FROM place p WHERE p.id = $1`,
    [placeId, id, roleId],
  );
}

export type ResponsibleGroupRefusal =
  /** No group with a role in the place, whether it exists or not. */
  | "unknown_group"
  /** The actor manages the place, but without all rights of its leads or of the role of the group. */
  | "role_not_assignable";

/** Locks for changing the responsible group. Comes before the check of the rights in the place. */
export async function lockResponsibleGroup(
  client: PoolClient,
  placeId: string,
  groupId: string | null,
): Promise<void> {
  await client.query("SELECT app.lock_place_groups($1, $2)", [
    placeId,
    groupId !== null && UUID.test(groupId) ? groupId : null,
  ]);
  await lockPlace(client, placeId);
}

/** Whether naming the group, or none with null, changes the place, or why it is refused. */
export async function checkResponsibleGroup(
  client: PoolClient,
  placeId: string,
  groupId: string | null,
): Promise<"same" | "change" | ResponsibleGroupRefusal> {
  if (groupId !== null && !UUID.test(groupId)) return "unknown_group";
  const { rows } = await client.query<{
    responsible: boolean;
    allowed: boolean;
  }>(
    `SELECT pg.responsible,
            app.may_give_place_role(pg.place_id, pg.role_id)
              AND ($2::uuid IS NULL OR app.may_make_responsible(pg.place_id, pg.group_id)) AS allowed
       FROM place_group pg
      WHERE pg.place_id = $1
        AND CASE WHEN $2::uuid IS NULL THEN pg.responsible ELSE pg.group_id = $2::uuid END`,
    [placeId, groupId],
  );
  const row = rows[0];
  if (!row) return groupId === null ? "same" : "unknown_group";
  if (row.responsible === (groupId !== null)) return "same";
  return row.allowed ? "change" : "role_not_assignable";
}

/**
 * Names the group instead of the former one, or none with null. Its leads lose what they had as
 * such, maybe the actor too, so nothing that needs project.manage may follow. The database refuses it
 * when nobody else would manage the place (isLastManagerError).
 */
export async function setResponsibleGroup(
  client: PoolClient,
  placeId: string,
  groupId: string | null,
): Promise<void> {
  await client.query(
    groupId === null
      ? "UPDATE place_group SET responsible = false WHERE place_id = $1 AND responsible"
      : "UPDATE place_group SET responsible = true WHERE place_id = $1 AND group_id = $2",
    groupId === null ? [placeId] : [placeId, groupId],
  );
}

export type NewPlaceGroups = {
  /** The groups the actor belongs to, by name. */
  groups: GroupCandidate[];
  /** Roles the group can get, the one with the fewest permissions first. */
  roles: PlaceRole[];
};

/**
 * What whoever creates a place can choose from. Null when the actor may create none in the
 * workspace, or is a token.
 */
export function listNewPlaceGroups(
  actor: Actor,
  workspaceId: string,
): Promise<NewPlaceGroups | null> {
  if (!UUID.test(workspaceId) || actor.tokenId !== undefined) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const may = (
      permission: "projects.create" | "teamspaces.create" | "bases.create",
    ) => clientHasWorkspacePermission(client, workspaceId, permission);
    if (
      !(await may("projects.create")) &&
      !(await may("teamspaces.create")) &&
      !(await may("bases.create"))
    ) {
      return null;
    }
    const groups = await client.query<GroupCandidate>(
      `SELECT id, name, description, member_count AS "memberCount", external_count AS "externalCount"
         FROM app.own_groups($1) ORDER BY lower(name), id`,
      [workspaceId],
    );
    const roles = await client.query<PlaceRole>(
      `SELECT ${OFFERED_ROLE_COLUMNS} FROM role r WHERE ${PLACE_ROLE_SQL} AND ${WITHIN_MANAGER_SQL}
        ORDER BY ${OFFERED_ROLE_ORDER}`,
      [workspaceId],
    );
    return { groups: groups.rows, roles: roles.rows };
  });
}
