import type { PoolClient } from "pg";
import type { Target } from "@/lib/pages/collab";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The inspection of the actor with this id, open or not: withInspection decides that. */
export async function selectOwnInspection(
  client: PoolClient,
  inspectionId: string,
): Promise<{ areaId: string; workspaceId: string } | null> {
  if (!UUID.test(inspectionId)) return null;
  const { rows } = await client.query<{ areaId: string; workspaceId: string }>(
    `SELECT area_id AS "areaId", workspace_id AS "workspaceId" FROM inspection
      WHERE id = $1 AND account_id = app.acting_account()`,
    [inspectionId],
  );
  return rows[0] ?? null;
}

/**
 * In which personal area each of the objects lies, by its id in lower case. What lies in none and what
 * the actor does not see in the transaction is left out. A task of the team that an own project only
 * shows lies in none.
 */
export async function selectAreasOf(
  client: PoolClient,
  targets: Target[],
): Promise<Map<string, string>> {
  const ids = targets.map(({ id }) => id).filter((id) => UUID.test(id));
  if (ids.length === 0) return new Map();
  const { rows } = await client.query<{ id: string; area: string }>(
    `SELECT o.id, COALESCE(pl.area_id, pl.id) AS area
       FROM (SELECT id, place_id FROM page WHERE id = ANY ($1::uuid[])
             UNION ALL SELECT id, place_id FROM file WHERE id = ANY ($1::uuid[])
             UNION ALL SELECT id, place_id FROM board WHERE id = ANY ($1::uuid[])
             UNION ALL SELECT id, id FROM project WHERE id = ANY ($1::uuid[])
             UNION ALL SELECT task_id, project_id FROM task_project
                        WHERE task_id = ANY ($1::uuid[]) AND grants) o
       JOIN place pl ON pl.id = o.place_id
      WHERE pl.kind = 'personal' OR pl.area_id IS NOT NULL`,
    [ids],
  );
  return new Map(rows.map(({ id, area }) => [id, area]));
}
