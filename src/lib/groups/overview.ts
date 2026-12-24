import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { TeamPlaceKind } from "@/lib/permissions";
import { UUID } from "./shared";

export type GroupPlace = {
  kind: TeamPlaceKind;
  id: string;
  name: string;
  roleName: string;
  responsible: boolean;
};

export type GroupOverview = {
  /** Names of those who lead the group. */
  leads: string[];
  places: GroupPlace[];
};

/**
 * Who leads each group of the workspace and where it has a role, by the id of the group; a group
 * without both is missing. Row level security bounds it to the groups and places the actor sees,
 * so a hidden place is neither named nor counted.
 */
export function listGroupOverview(
  actor: Actor,
  workspaceId: string,
): Promise<Map<string, GroupOverview>> {
  const result = new Map<string, GroupOverview>();
  if (!UUID.test(workspaceId)) return Promise.resolve(result);
  const of = (id: string) => {
    let entry = result.get(id);
    if (!entry) result.set(id, (entry = { leads: [], places: [] }));
    return entry;
  };
  return withActingAccount(actor, async (client) => {
    const leads = await client.query<{ groupId: string; name: string }>(
      `SELECT gm.group_id AS "groupId", u.name
         FROM account_group_member gm JOIN auth_user u ON u.id = gm.user_id
        WHERE gm.workspace_id = $1 AND gm.lead
        ORDER BY lower(u.name), u.id`,
      [workspaceId],
    );
    for (const { groupId, name } of leads.rows) of(groupId).leads.push(name);
    const places = await client.query<GroupPlace & { groupId: string }>(
      `SELECT pg.group_id AS "groupId", pg.kind, pg.place_id AS id,
              COALESCE(p.name, t.name, b.name) AS name, r.name AS "roleName", pg.responsible
         FROM place_group pg
         JOIN role r ON r.id = pg.role_id
         LEFT JOIN project p ON p.id = pg.place_id
         LEFT JOIN teamspace t ON t.id = pg.place_id
         LEFT JOIN base b ON b.id = pg.place_id
        WHERE pg.workspace_id = $1 AND COALESCE(p.name, t.name, b.name) IS NOT NULL
        ORDER BY lower(COALESCE(p.name, t.name, b.name)), pg.place_id`,
      [workspaceId],
    );
    for (const { groupId, ...place } of places.rows) {
      of(groupId).places.push(place);
    }
    return result;
  });
}
