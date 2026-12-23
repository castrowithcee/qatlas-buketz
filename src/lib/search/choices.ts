import type { Actor } from "@/lib/auth/actor";
import type { Color } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";

/** What a search can be narrowed to. Holds nothing that the actor does not see elsewhere. */
export type SearchChoices = {
  /** The own ones, by name. */
  workspaces: { id: string; name: string }[];
  /** The visible ones, archived or not, by name. */
  places: {
    id: string;
    kind: PlaceKind;
    name: string;
    workspaceId: string;
    archived: boolean;
    /** Of a project. */
    color: Color | null;
  }[];
  /** Who has access to one of these places, by name. */
  people: { id: string; name: string }[];
};

export function getSearchChoices(actor: Actor): Promise<SearchChoices> {
  return withActingAccount(actor, async (client) => {
    // An instance admin reads every workspace row, hence the membership.
    const workspaces = await client.query<SearchChoices["workspaces"][number]>(
      `SELECT w.id, w.name FROM workspace w
        WHERE EXISTS (SELECT 1 FROM workspace_member m WHERE m.workspace_id = w.id AND m.user_id = $1)
        ORDER BY lower(w.name), w.id`,
      [actor.accountId],
    );
    const places = await client.query<SearchChoices["places"][number]>(
      `SELECT p.id, p.kind, e.title AS name, p.workspace_id AS "workspaceId", e.archived,
              (SELECT pr.color FROM project pr WHERE pr.id = p.id) AS color
         FROM place p JOIN search_entry e ON e.kind = p.kind AND e.object_id = p.id
        ORDER BY lower(e.title), p.id`,
    );
    // The policies leave the members and groups of the visible places. Who manages every place of a
    // workspace is a member of none of them. Not all members: a guest does not learn of the others.
    const people = await client.query<SearchChoices["people"][number]>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id IN (
          SELECT pm.user_id FROM place_member pm
          UNION
          SELECT gm.user_id FROM place_group pg JOIN account_group_member gm ON gm.group_id = pg.group_id
          UNION
          SELECT wm.user_id
            FROM workspace_member wm
            JOIN role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'places.manage'
           WHERE wm.workspace_id IN (SELECT p.workspace_id FROM place p))
        ORDER BY lower(u.name), u.id`,
    );
    return {
      workspaces: workspaces.rows,
      places: places.rows,
      people: people.rows,
    };
  });
}
