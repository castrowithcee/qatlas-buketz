import type { Actor } from "@/lib/auth/actor";
import type { Color } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";
import { placeNameSql } from "./place-name";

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
    /** The personal area it is or, as a project, lies in. */
    personalAreaId: string | null;
  }[];
  /** Whether pages are shared with the actor that it finds in none of them. */
  shared: boolean;
  /** Who has access to one of these places, by name. */
  people: { id: string; name: string }[];
  /** The own agents, by name. */
  agents: { id: string; name: string }[];
  /** Of the workspaces with one of these places, inactive ones too, in the order of the catalog. */
  labels: { id: string; name: string; active: boolean; workspaceId: string }[];
};

export function getSearchChoices(actor: Actor): Promise<SearchChoices> {
  return withActingAccount(actor, async (client) => {
    // An instance admin reads every workspace row, hence the membership.
    const workspaces = await client.query<SearchChoices["workspaces"][number]>(
      `SELECT w.id, w.name FROM workspace w
        WHERE EXISTS (SELECT 1 FROM workspace_member m WHERE m.workspace_id = w.id AND m.user_id = $1)
          AND NOT app.is_workspace_deleted(w.id)
        ORDER BY lower(w.name), w.id`,
      [actor.accountId],
    );
    const places = await client.query<SearchChoices["places"][number]>(
      `SELECT p.id, p.kind, ${placeNameSql("p", "e")} AS name, p.workspace_id AS "workspaceId", e.archived,
              (SELECT pr.color FROM project pr WHERE pr.id = p.id) AS color,
              COALESCE(p.area_id, p.personal_id) AS "personalAreaId"
         FROM place p JOIN search_entry e ON e.kind = p.kind AND e.object_id = p.id
        ORDER BY lower(${placeNameSql("p", "e")}), p.id`,
    );
    // The policies leave the members and groups of the visible places. Who manages every place of a
    // workspace is a member of none of them, and sees no personal area and no project in one. Not all members: a guest does
    // not learn of the others.
    const people = await client.query<SearchChoices["people"][number]>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id IN (
          SELECT pm.user_id FROM place_member pm
          UNION
          SELECT gm.user_id FROM place_group pg JOIN account_group_member gm ON gm.group_id = pg.group_id
          UNION
          SELECT pe.owner_id FROM personal pe
          UNION
          SELECT app.area_owner(p.id) FROM place p WHERE p.area_id IS NOT NULL
          UNION
          SELECT wm.user_id
            FROM workspace_member wm
            JOIN role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'places.manage'
           WHERE wm.workspace_id IN (SELECT p.workspace_id FROM place p
                                       WHERE p.kind <> 'personal' AND p.area_id IS NULL))
        AND NOT u.is_agent
        ORDER BY lower(u.name), u.id`,
    );
    const agents = await client.query<{ id: string; name: string }>(
      // Those of a workspace where a visible project offers them.
      `SELECT a.id, a.name FROM agent a
        WHERE a.deleted_at IS NULL
          AND (a.user_id = $1 OR a.id IN (SELECT o.agent_id FROM project_agent o))
        ORDER BY lower(a.name), a.id`,
      [actor.accountId],
    );
    const labels = await client.query<SearchChoices["labels"][number]>(
      `SELECT l.id, l.name, l.active, l.workspace_id AS "workspaceId"
         FROM label l JOIN workspace w ON w.id = l.workspace_id
        WHERE w.id = ANY ($1::uuid[])
        ORDER BY lower(w.name), w.id, l.position, l.id`,
      [places.rows.map(({ workspaceId }) => workspaceId)],
    );
    const shared = await client.query<{ any: boolean }>(
      `SELECT EXISTS (SELECT app.pages_shared_with_me()) AS "any"`,
    );
    return {
      workspaces: workspaces.rows,
      places: places.rows,
      shared: shared.rows[0]!.any,
      people: people.rows,
      agents: agents.rows,
      labels: labels.rows,
    };
  });
}

/** A place into which something from the trash can be put. */
export type RestoreTarget = {
  id: string;
  /** A base takes only files. */
  kind: PlaceKind;
  name: string;
  /** Whether tasks that are not in this project may be put into it. */
  shareable: boolean;
};

/** The places of a workspace in use in which the actor may edit, by name. */
export function listRestoreTargets(
  actor: Actor,
  workspaceId: string,
): Promise<RestoreTarget[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<RestoreTarget>(
      `SELECT p.id, p.kind, COALESCE(pr.name, ts.name, b.name, app.personal_name(p.id)) AS name,
              CASE WHEN pr.id IS NULL THEN false ELSE app.may_share_tasks_of(pr.id) END AS shareable
         FROM place p
         LEFT JOIN project pr ON pr.id = p.id AND pr.archived_at IS NULL
         LEFT JOIN teamspace ts ON ts.id = p.id AND ts.archived_at IS NULL
         LEFT JOIN personal pe ON pe.id = p.id
         LEFT JOIN base b ON b.id = p.id AND b.archived_at IS NULL
        WHERE p.workspace_id = $1 AND COALESCE(pr.id, ts.id, pe.id, b.id) IS NOT NULL
          AND p.id IN (SELECT app.places_with_permission('project.edit'))
        ORDER BY lower(COALESCE(pr.name, ts.name, b.name, app.personal_name(p.id))), p.id`,
      [workspaceId],
    );
    return rows;
  });
}
