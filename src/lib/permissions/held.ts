import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { ProjectPermission } from "./catalog";

/** The permissions that decide what somebody reads in a place. */
const READING = [
  "project.view",
  "project.history",
  // Only who may edit sees the earlier versions of a file.
  "project.edit",
  "project.manage",
] as const satisfies ProjectPermission[];

/** The places of a workspace in which an actor holds a permission, by permission. */
export type HeldPermissions = Partial<
  Record<(typeof READING)[number], string[]>
>;

/** What the actor may read in the projects and teamspaces of a workspace, without those in personal areas. */
export const readHeldPermissions = (
  actor: Actor,
  workspaceId: string,
): Promise<HeldPermissions> =>
  readHeld(
    actor,
    workspaceId,
    "kind IN ('project', 'teamspace') AND area_id IS NULL",
  );

/** The same in every place that the actor sees, bases and personal areas included, its own and others. */
export const readAllHeldPermissions = (
  actor: Actor,
  workspaceId: string,
): Promise<HeldPermissions> => readHeld(actor, workspaceId, "true");

function readHeld(
  actor: Actor,
  workspaceId: string,
  condition: string,
): Promise<HeldPermissions> {
  return withActingAccount(actor, async (client) => {
    const held: HeldPermissions = {};
    for (const permission of READING) {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM place
          WHERE workspace_id = $1 AND ${condition}
            AND id IN (SELECT app.places_with_permission($2))`,
        [workspaceId, permission],
      );
      held[permission] = rows.map(({ id }) => id);
    }
    return held;
  });
}

/**
 * Whether the actor is a member of the workspace, its token reaches it and it holds all of these
 * permissions.
 */
export function stillHolds(
  actor: Actor,
  workspaceId: string,
  held: HeldPermissions,
): Promise<boolean> {
  return withActingAccount(actor, async (client) => {
    const conditions = READING.map(
      (permission, i) =>
        `NOT EXISTS (SELECT unnest($${i + 2}::uuid[])
                     EXCEPT SELECT app.places_with_permission('${permission}'))`,
    );
    const { rows } = await client.query<{ holds: boolean }>(
      `SELECT app.is_workspace_member($1) AND ${conditions.join(" AND ")} AS holds`,
      [workspaceId, ...READING.map((permission) => held[permission] ?? [])],
    );
    return rows[0]!.holds;
  });
}
