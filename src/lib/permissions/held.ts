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

/**
 * The places of a workspace in which an actor holds a permission, by permission. chats: the channels and direct
 * conversations that it reads, only for what shows them.
 */
export type HeldPermissions = Partial<
  Record<(typeof READING)[number] | "chats", string[]>
>;

/** What the actor may read in the projects, teamspaces and bases of the team in a workspace. */
export const readHeldPermissions = (actor: Actor, workspaceId: string) =>
  readHeld(
    actor,
    workspaceId,
    "kind IN ('project', 'teamspace', 'base') AND area_id IS NULL",
  );

/**
 * The same in every place that the actor sees, personal areas included, its own and others: an entry of a base
 * names what lies in any of them.
 */
export const readAllHeldPermissions = (actor: Actor, workspaceId: string) =>
  readHeld(actor, workspaceId, "true");

function readHeld(
  actor: Actor,
  workspaceId: string,
  places: string,
): Promise<HeldPermissions> {
  return withActingAccount(actor, async (client) => {
    const held: HeldPermissions = {};
    for (const permission of READING) {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM place
          WHERE workspace_id = $1 AND ${places}
            AND id IN (SELECT app.places_with_permission($2))`,
        [workspaceId, permission],
      );
      held[permission] = rows.map(({ id }) => id);
    }
    return held;
  });
}

/**
 * Whether the actor is a member of the workspace, its token reaches it, it holds all of these
 * permissions and still reads these chats.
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
      `SELECT app.is_workspace_member($1) AND ${conditions.join(" AND ")}
              AND NOT EXISTS (SELECT unnest($${READING.length + 2}::uuid[])
                              EXCEPT SELECT app.readable_chat_channels()) AS holds`,
      [
        workspaceId,
        ...READING.map((permission) => held[permission] ?? []),
        held.chats ?? [],
      ],
    );
    return rows[0]!.holds;
  });
}
