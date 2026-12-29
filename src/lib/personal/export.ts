import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { inScopeSql } from "@/lib/places/private";

/**
 * What an export asks about the personal area of the acting account. No operation takes the id of an
 * account, so nobody can ask about the area of somebody else.
 */

/**
 * SQL for the area that the actor may export in the workspace $1: its own one, while the account is
 * open and still a member. A token has to reach the whole workspace and to see projects and bases,
 * otherwise some would be missing without a word.
 */
const EXPORTABLE = `SELECT pe.id FROM personal pe
  WHERE pe.workspace_id = $1 AND pe.owner_id = app.acting_account()
    AND app.token_covers_workspace(pe.workspace_id, '{personal,project,base}')
    AND EXISTS (SELECT 1 FROM auth_user u WHERE u.id = pe.owner_id AND u.locked_at IS NULL)`;

export async function clientMayExportArea(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
): Promise<boolean> {
  const { rows } = await client.query(EXPORTABLE, [workspaceId]);
  return rows.length === 1;
}

/** The area itself, a project or a base in it. */
export type OwnPlace = {
  kind: "personal" | "project" | "base";
  id: string;
  name: string;
  hasPages: boolean;
};
/** What the export says about itself, in the form of the export of a workspace. */
export type OwnAreaHead = {
  /** The time of the transaction. */
  asOf: Date;
  /** instructions: what agents are told, empty without a text. */
  workspace: { id: string; name: string; instructions: string };
  exportedBy: { id: string; name: string };
};

const OWN_PLACES = `SELECT pl.kind, pl.id, pl.workspace_id, COALESCE(pr.name, b.name, app.personal_name(pl.id)) AS name
   FROM place pl LEFT JOIN project pr ON pr.id = pl.id LEFT JOIN base b ON b.id = pl.id
  WHERE ${inScopeSql("own", "pl.id")}`;

/** The area first. Null when there is none that the actor may export. */
export function getOwnAreaForExport(
  actor: Actor,
  workspaceId: string,
): Promise<{ head: OwnAreaHead; places: OwnPlace[] } | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await clientMayExportArea(client, workspaceId))) return null;
    const { rows } = await client.query<OwnAreaHead>(
      `SELECT now() AS "asOf",
              json_build_object('id', w.id, 'name', w.name, 'instructions',
                COALESCE((SELECT i.text FROM instructions i WHERE i.id = w.id), '')) AS workspace,
              json_build_object('id', u.id, 'name', u.name) AS "exportedBy"
         FROM workspace w JOIN auth_user u ON u.id = app.acting_account()
        WHERE w.id = $1`,
      [workspaceId],
    );
    const places = await client.query<OwnPlace>(
      `SELECT o.kind, o.id, o.name,
              EXISTS (SELECT 1 FROM page p WHERE p.place_id = o.id AND p.deleted_at IS NULL) AS "hasPages"
         FROM (${OWN_PLACES}) o
        WHERE o.workspace_id = $1
        ORDER BY o.kind = 'personal' DESC, o.kind DESC, lower(o.name), o.id`,
      [workspaceId],
    );
    return { head: rows[0]!, places: places.rows };
  });
}

/** Where the pages of an own place are. Null for every other place, also one that the actor sees. */
export function locateOwnPlace(
  actor: Actor,
  placeId: string,
): Promise<{ workspaceId: string; placeId: string; title: string } | null> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      workspaceId: string;
      placeId: string;
      title: string;
    }>(
      `SELECT o.workspace_id AS "workspaceId", o.id AS "placeId", o.name AS title
         FROM (${OWN_PLACES}) o WHERE o.id = $1`,
      [placeId],
    );
    return rows[0] ?? null;
  });
}
