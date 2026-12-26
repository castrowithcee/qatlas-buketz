import type { PoolClient } from "pg";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import { EXTERNAL_SQL, strongestRoleSql } from "./roles";

/** What everything has in common that moves from one place to another. */

type Place = { kind: PlaceKind; id: string };

/** From the outside in: after the lock of a tree and before that of any page, folder or file. */
export async function lockPlaces(
  client: PoolClient,
  placeIds: string[],
): Promise<void> {
  await client.query("SELECT app.lock_places($1::uuid[])", [placeIds]);
}

/** What lies there goes into or out of a personal area only through who manages its place. All others copy it. */
export type CopyOnly = {
  status: "copy_only";
  /** Who would see a copy without seeing every place the original is in. */
  newReaders: PlaceReader[];
};
export type TargetRefusal =
  { status: "place_not_found" | "place_forbidden" } | CopyOnly;

/**
 * Whether the actor may put something of the workspace into the place, and whether it is archived.
 * `leaving`: the places in which what moves lies now, none for something new or a copy.
 */
export async function checkTarget(
  client: PoolClient,
  workspaceId: string,
  target: Place,
  leaving: string[],
): Promise<{ status: "ok"; archived: boolean } | TargetRefusal> {
  const may = (permission: "project.view" | "project.edit") =>
    clientHasPlacePermission(client, target.kind, target.id, permission);
  if (!(await may("project.view"))) return { status: "place_not_found" };
  const place = await client.query<{ archived: boolean }>(
    `SELECT COALESCE((SELECT archived_at IS NOT NULL FROM project WHERE id = $1),
                     (SELECT archived_at IS NOT NULL FROM teamspace WHERE id = $1),
                     (SELECT archived_at IS NOT NULL FROM base WHERE id = $1), false) AS archived
       FROM place WHERE id = $1 AND workspace_id = $2`,
    [target.id, workspaceId],
  );
  if (!place.rows[0]) return { status: "place_not_found" };
  if (!(await may("project.edit"))) return { status: "place_forbidden" };
  const { archived } = place.rows[0];
  // An archived one takes no copy either.
  if (!archived) {
    const held = await client.query(
      "SELECT 1 FROM unnest($1::uuid[]) AS p (id) WHERE NOT app.may_take_to(p.id, $2) LIMIT 1",
      [leaving, target.id],
    );
    if (held.rows.length > 0) {
      const newReaders = await selectNewReaders(client, leaving, target.id);
      return { status: "copy_only", newReaders };
    }
  }
  return { status: "ok", archived };
}

/** Who sees the target, but not every one of the other places. */
async function selectNewReaders(
  client: PoolClient,
  fromIds: string[],
  toId: string,
): Promise<PlaceReader[]> {
  const readers = new Map<string, PlaceReader>();
  for (const fromId of new Set(fromIds)) {
    if (fromId === toId.toLowerCase()) continue;
    for (const reader of await selectReadersOfOne(client, toId, fromId)) {
      readers.set(reader.id, reader);
    }
  }
  return [...readers.values()];
}

/** SQL: whether the place is an archived base, whose files and folders stay as they are. */
export const inArchivedBaseSql = (placeId: string) =>
  `EXISTS (SELECT 1 FROM base ab WHERE ab.id = ${placeId} AND ab.archived_at IS NOT NULL)`;

/**
 * Keeps the bases among the places from being archived until the end of the transaction, and tells
 * whether none of them is. After lockPlaces.
 */
export async function holdBases(
  client: PoolClient,
  placeIds: string[],
): Promise<boolean> {
  const { rows } = await client.query<{ open: boolean }>(
    "SELECT app.hold_bases($1) AS open",
    [placeIds],
  );
  return rows[0]!.open;
}

/** Somebody who sees one of two places and not the other. */
export type PlaceReader = {
  id: string;
  name: string;
  /** In the place they see; the one in the workspace for an owner without a role there. */
  roleName: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
};

/** Who would start and who would stop to see what goes from one place to the other. */
export async function compareReaders(
  client: PoolClient,
  fromId: string,
  toId: string,
): Promise<{ newReaders: PlaceReader[]; losingReaders: PlaceReader[] }> {
  return {
    newReaders: await selectReadersOfOne(client, toId, fromId),
    losingReaders: await selectReadersOfOne(client, fromId, toId),
  };
}

/**
 * Who would start to see the history and the earlier versions of pages that go from one place to the
 * other, whether they see them now or not. Nobody when the actor may not see the history where they are:
 * it stays with that place then.
 */
export async function selectNewHistoryReaders(
  client: PoolClient,
  fromId: string,
  toId: string,
): Promise<PlaceReader[]> {
  const { rows } = await client.query<{ goesAlong: boolean }>(
    `SELECT app.has_place_permission($1, 'project.history') AS "goesAlong"`,
    [fromId],
  );
  return rows[0]!.goesAlong
    ? selectReadersOfOne(client, toId, fromId, "project.history")
    : [];
}

/** Who has the permission in the place but not in the other one. The actor has to see both. */
async function selectReadersOfOne(
  client: PoolClient,
  placeId: string,
  otherId: string,
  permission: "project.view" | "project.history" = "project.view",
): Promise<PlaceReader[]> {
  // Owners see every place but a personal area and its projects, so they appear only where one is
  // involved. The role of the workspace is shown for them alone, others may be hidden from the actor.
  const { rows } = await client.query<PlaceReader>(
    `SELECT u.id, u.name, COALESCE(s.name, r.name) AS "roleName", ${EXTERNAL_SQL} AS external
       FROM place pl
       JOIN workspace_member wm ON wm.workspace_id = pl.workspace_id
       JOIN auth_user u ON u.id = wm.user_id
       LEFT JOIN role r ON r.id = wm.role_id
       LEFT JOIN LATERAL (${strongestRoleSql("$1", "u.id")}) s ON true
      WHERE pl.id = $1
        AND u.id IN (SELECT app.accounts_with_permission($1, $3)
                     EXCEPT SELECT app.accounts_with_permission($2, $3))
      ORDER BY lower(u.name), lower(u.email), u.id`,
    [placeId, otherId, permission],
  );
  return rows;
}
