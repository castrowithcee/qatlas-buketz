import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  clientHasPlacePermission,
  type TeamPlaceKind,
} from "@/lib/permissions";
import {
  EXTERNAL_SQL,
  isLastManagerError,
  lockPlace,
  type PlaceRole,
} from "@/lib/places";
import { OFFERED_ROLE_COLUMNS, OFFERED_ROLE_ORDER } from "@/lib/places/roles";
import { lockGroup, pageOf, UUID, type GroupCursor } from "./shared";

/**
 * The roles of groups in a place, for every kind of place. Listing needs project.view, every change
 * needs project.manage and a person, never a token. A project in a personal area takes no groups. Nobody gives a role with rights they do not hold
 * in the place themselves. The changes and what they do to the access of the members are recorded by
 * triggers.
 *
 * As in src/lib/places the kind comes first, and an id of another kind does not exist.
 */

export type PlaceGroup = {
  /** The group. */
  id: string;
  name: string;
  memberCount: number;
  roleId: string;
  roleName: string;
  /** Whether it is the one responsible for the place, whose leads manage it. */
  responsible: boolean;
  /** Of the role in this place, not of the group. */
  version: number;
};

const COLUMNS = `g.id, g.name, pg.role_id AS "roleId", r.name AS "roleName", pg.responsible, pg.version,
       (SELECT count(*)::integer FROM account_group_member m WHERE m.group_id = g.id) AS "memberCount"`;
const FROM = `FROM place_group pg
         JOIN account_group g ON g.id = pg.group_id
         JOIN role r ON r.id = pg.role_id
        WHERE pg.place_id = $1`;

const mayManage = async (
  client: PoolClient,
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
) =>
  actor.tokenId === undefined &&
  (await clientHasPlacePermission(client, kind, placeId, "project.manage")) &&
  (
    await client.query(
      "SELECT 1 FROM place WHERE id = $1 AND area_id IS NULL",
      [placeId],
    )
  ).rowCount === 1;

export type ListPlaceGroupsResult =
  | {
      status: "ok";
      groups: PlaceGroup[];
      /** Where the next page starts; null on the last page. */
      next: GroupCursor | null;
      /** Roles the actor can give here, the one with the fewest permissions first. */
      roles: PlaceRole[];
      canManage: boolean;
    }
  | { status: "forbidden" };

/** The groups with a role in the place, sorted by lower(name), id: a page, or all without a limit. */
export function listPlaceGroups(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  input: { limit: number | null; after: GroupCursor | null } = {
    limit: null,
    after: null,
  },
): Promise<ListPlaceGroupsResult> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.view"))
    ) {
      return { status: "forbidden" as const };
    }
    // One extra row tells whether another page follows.
    const { rows } = await client.query<PlaceGroup & { sortName: string }>(
      `SELECT ${COLUMNS}, lower(g.name) AS "sortName"
         ${FROM}
          AND ($2::text IS NULL OR (lower(g.name), g.id) > ($2::text, $3::uuid))
        ORDER BY lower(g.name), g.id
        LIMIT $4`,
      [
        placeId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit === null ? null : input.limit + 1,
      ],
    );
    const roles = await client.query<PlaceRole>(
      `SELECT ${OFFERED_ROLE_COLUMNS}
         FROM role r JOIN place p ON p.id = $1
        WHERE r.level = 'project' AND (r.workspace_id IS NULL OR r.workspace_id = p.workspace_id)
          AND app.may_give_place_role(p.id, r.id)
        ORDER BY ${OFFERED_ROLE_ORDER}`,
      [placeId],
    );
    const { items, next } = pageOf(rows, input.limit);
    return {
      status: "ok" as const,
      groups: items,
      next,
      roles: roles.rows,
      canManage: await mayManage(client, kind, actor, placeId),
    };
  });
}

/** What the confirmation shows: how many people get access, and how many of them are external. */
export type GroupCandidate = {
  id: string;
  name: string;
  description: string;
  memberCount: number;
  externalCount: number;
};

/**
 * The groups that can still get a role in the place, by name. Null when the actor may not manage
 * it. A guest of the workspace who manages a place finds only the groups it sees anyway.
 */
export function listGroupCandidates(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
): Promise<GroupCandidate[] | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await mayManage(client, kind, actor, placeId))) return null;
    const { rows } = await client.query<GroupCandidate>(
      `SELECT g.id, g.name, g.description, c.members AS "memberCount", c.external AS "externalCount"
         FROM account_group g
         JOIN place p ON p.workspace_id = g.workspace_id
        CROSS JOIN LATERAL (
          SELECT count(*)::integer AS members,
                 (count(*) FILTER (WHERE ${EXTERNAL_SQL}))::integer AS external
            FROM account_group_member gm
            JOIN workspace_member wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id
           WHERE gm.group_id = g.id) c
        WHERE p.id = $1
          AND NOT EXISTS (SELECT 1 FROM place_group pg WHERE pg.place_id = p.id AND pg.group_id = g.id)
        ORDER BY lower(g.name), g.id`,
      [placeId],
    );
    return rows;
  });
}

type RoleRefusal = "invalid_role" | "role_not_assignable";

/** Why the role cannot be given in the place, null when it can. */
async function roleRefusal(
  client: PoolClient,
  placeId: string,
  roleId: string,
): Promise<RoleRefusal | null> {
  if (!UUID.test(roleId)) return "invalid_role";
  const { rows } = await client.query<{ assignable: boolean }>(
    `SELECT app.may_give_place_role(p.id, r.id) AS assignable
       FROM role r JOIN place p ON p.id = $2
      WHERE r.id = $1 AND r.level = 'project'
        AND (r.workspace_id IS NULL OR r.workspace_id = p.workspace_id)`,
    [roleId, placeId],
  );
  if (!rows[0]) return "invalid_role";
  return rows[0].assignable ? null : "role_not_assignable";
}

async function selectPlaceGroup(
  client: PoolClient,
  placeId: string,
  groupId: string,
): Promise<PlaceGroup | null> {
  const { rows } = await client.query<PlaceGroup>(
    `SELECT ${COLUMNS} ${FROM} AND g.id = $2`,
    [placeId, groupId],
  );
  return rows[0] ?? null;
}

export type AddPlaceGroupResult =
  | { status: "added"; group: PlaceGroup }
  | { status: "forbidden" | RoleRefusal | "unknown_group" | "already_added" };

/** Gives a group a role in the place. All its members have it from then on. */
export function addPlaceGroup(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  input: { groupId: string; roleId: string },
): Promise<AddPlaceGroupResult> {
  const { groupId, roleId } = input;
  if (!UUID.test(placeId)) return Promise.resolve({ status: "forbidden" });
  return withActingAccount<AddPlaceGroupResult>(actor, async (client) => {
    if (UUID.test(groupId)) await lockGroup(client, groupId);
    await lockPlace(client, placeId);
    // After the locks: a revocation that committed meanwhile is seen here.
    if (!(await mayManage(client, kind, actor, placeId))) {
      return { status: "forbidden" };
    }
    if (!UUID.test(groupId)) return { status: "unknown_group" };
    const group = await client.query(
      `SELECT 1 FROM account_group g JOIN place p ON p.workspace_id = g.workspace_id
        WHERE g.id = $1 AND p.id = $2`,
      [groupId, placeId],
    );
    if (group.rowCount === 0) return { status: "unknown_group" };
    const refused = await roleRefusal(client, placeId, roleId);
    if (refused) return { status: refused };
    const inserted = await client.query(
      `INSERT INTO place_group (place_id, workspace_id, kind, group_id, role_id)
       SELECT p.id, p.workspace_id, p.kind, $2::uuid, $3::uuid FROM place p WHERE p.id = $1
       ON CONFLICT (place_id, group_id) DO NOTHING`,
      [placeId, groupId, roleId],
    );
    if (inserted.rowCount === 0) return { status: "already_added" };
    return {
      status: "added",
      group: (await selectPlaceGroup(client, placeId, groupId))!,
    };
  });
}

export type ChangePlaceGroupResult =
  | { status: "changed"; group: PlaceGroup }
  | { status: "forbidden" | RoleRefusal | "unknown_group" | "last_manager" }
  | VersionConflict;

/** Gives a group that has a role in the place another one. */
export function changePlaceGroupRole(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  groupId: string,
  input: { roleId: string; version: number },
): Promise<ChangePlaceGroupResult> {
  return withPlaceGroup<ChangePlaceGroupResult>(
    kind,
    actor,
    placeId,
    groupId,
    input.version,
    async (client) => {
      const refused = await roleRefusal(client, placeId, input.roleId);
      if (refused) return { status: refused };
      await client.query(
        "UPDATE place_group SET role_id = $3 WHERE place_id = $1 AND group_id = $2",
        [placeId, groupId, input.roleId],
      );
      return {
        status: "changed",
        group: (await selectPlaceGroup(client, placeId, groupId))!,
      };
    },
  );
}

export type RemovePlaceGroupResult =
  | { status: "removed" }
  | { status: "forbidden" | "unknown_group" | "last_manager" }
  | VersionConflict;

/** Takes its role in the place from a group. Its members lose what they had through it alone. */
export function removePlaceGroup(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  groupId: string,
  version: number,
): Promise<RemovePlaceGroupResult> {
  return withPlaceGroup<RemovePlaceGroupResult>(
    kind,
    actor,
    placeId,
    groupId,
    version,
    async (client) => {
      await client.query(
        "DELETE FROM place_group WHERE place_id = $1 AND group_id = $2",
        [placeId, groupId],
      );
      return { status: "removed" };
    },
  );
}

/** Runs change on the role of a group in the place, after locks, rights and version. */
async function withPlaceGroup<Result>(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  groupId: string,
  version: number,
  change: (client: PoolClient) => Promise<Result>,
): Promise<
  | Result
  | { status: "forbidden" | "unknown_group" | "last_manager" }
  | VersionConflict
> {
  if (!UUID.test(placeId)) return { status: "forbidden" };
  return withActingAccount<
    Result | { status: "forbidden" | "unknown_group" } | VersionConflict
  >(actor, async (client) => {
    if (UUID.test(groupId)) await lockGroup(client, groupId);
    await lockPlace(client, placeId);
    if (!(await mayManage(client, kind, actor, placeId))) {
      return { status: "forbidden" };
    }
    if (!UUID.test(groupId)) return { status: "unknown_group" };
    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM place_group WHERE place_id = $1 AND group_id = $2 FOR UPDATE",
      [placeId, groupId],
    );
    if (!rows[0]) return { status: "unknown_group" };
    if (rows[0].version !== version) {
      return { status: "version_conflict", currentVersion: rows[0].version };
    }
    return change(client);
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}
