import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  clientHasPlacePermission,
  type ContentPlaceKind,
} from "@/lib/permissions";
import { listPlaceMembers } from "./members";

/** What everything has in common that moves from one project or teamspace to another. */

type ContentPlace = { kind: ContentPlaceKind; id: string };

/** From the outside in: after the lock of a tree and before that of any page, folder or file. */
export async function lockPlaces(
  client: PoolClient,
  placeIds: string[],
): Promise<void> {
  await client.query("SELECT app.lock_places($1)", [placeIds]);
}

/** Whether the actor may put something of the workspace into the place, and whether it is archived. */
export async function checkTarget(
  client: PoolClient,
  workspaceId: string,
  target: ContentPlace,
): Promise<
  | { status: "ok"; archived: boolean }
  | { status: "place_not_found" | "place_forbidden" }
> {
  const may = (permission: "project.view" | "project.edit") =>
    clientHasPlacePermission(client, target.kind, target.id, permission);
  if (!(await may("project.view"))) return { status: "place_not_found" };
  const place = await client.query<{ archived: boolean }>(
    `SELECT COALESCE((SELECT archived_at IS NOT NULL FROM project WHERE id = $1),
                     (SELECT archived_at IS NOT NULL FROM teamspace WHERE id = $1)) AS archived
       FROM place WHERE id = $1 AND workspace_id = $2`,
    [target.id, workspaceId],
  );
  if (!place.rows[0]) return { status: "place_not_found" };
  if (!(await may("project.edit"))) return { status: "place_forbidden" };
  return { status: "ok", archived: place.rows[0].archived };
}

/** Who sees the target but not the other place. */
export async function selectNewReaders(
  client: PoolClient,
  targetId: string,
  placeId: string,
): Promise<string[]> {
  // Owners see every place, so they are never new.
  const { rows } = await client.query<{ id: string }>(
    `SELECT app.accounts_with_permission($1, 'project.view') AS id
     EXCEPT SELECT app.accounts_with_permission($2, 'project.view')`,
    [targetId, placeId],
  );
  return rows.map(({ id }) => id);
}

export type NewPlaceReader = {
  id: string;
  name: string;
  roleName: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
};

/** The accounts as members of the target. Null when the actor does not see it any more. */
export async function nameNewReaders(
  actor: Actor,
  target: ContentPlace,
  readers: string[],
): Promise<NewPlaceReader[] | null> {
  if (readers.length === 0) return [];
  const list = await listPlaceMembers(target.kind, actor, target.id);
  if (list.status !== "ok") return null;
  return list.members
    .filter(({ userId }) => readers.includes(userId))
    .map(({ userId, name, roleName, external }) => ({
      id: userId,
      name,
      roleName,
      external,
    }));
}
