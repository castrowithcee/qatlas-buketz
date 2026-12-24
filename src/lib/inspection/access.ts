import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import type { InspectedKind } from "./rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The entry of the log that the rights in the places read, see app.inspected_places. */
const INSPECTION_ACCESS_SETTING = "buketz.inspection_access";

export type InspectedObject = { kind: InspectedKind; id: string };

/**
 * Runs fn as the actor in a transaction that also reads the inspected area and the projects in it. This
 * is the only way in: it first writes to the log that the object is opened and commits that, and the
 * database gives the right for ten minutes and only to a read-only transaction that names this entry.
 *
 * Operations for the area run unchanged inside fn, one after the other, and read as somebody who may
 * only view. fn must read nothing but the object: the entry tells of that alone, the right does not
 * stop at it. "not_open" also when the area has no such object or it is in the trash. Never call it
 * inside withSharedTransaction, then the entry is not committed and nothing is found.
 */
export async function withInspection<T>(
  actor: Actor,
  inspectionId: string,
  object: InspectedObject,
  fn: (client: PoolClient) => Promise<T>,
): Promise<
  | {
      status: "open";
      /** For recordInspectionCopy. */ entryId: string;
      value: T;
    }
  | { status: "not_open" }
> {
  if (!UUID.test(inspectionId) || !UUID.test(object.id)) {
    return { status: "not_open" };
  }
  const entryId = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ entry: string | null }>(
      "SELECT app.open_inspected_object($1, $2, $3) AS entry",
      [inspectionId, object.kind, object.id],
    );
    return rows[0]!.entry;
  });
  if (!entryId) return { status: "not_open" };
  const value = await withSharedTransaction(actor, async (client) => {
    await client.query(
      "SELECT set_config($1, $2, true), set_config('transaction_read_only', 'on', true)",
      [INSPECTION_ACCESS_SETTING, entryId],
    );
    return fn(client);
  });
  return { status: "open", entryId, value };
}

/**
 * Notes in the transaction that writes a copy that the object of the entry went into a place of the
 * team. When it is false the copy must not be made: the inspection is over, the entry is older than
 * ten minutes, or the actor may not edit in the place.
 */
export async function recordInspectionCopy(
  client: Pick<PoolClient, "query">,
  entryId: string,
  placeId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ noted: boolean }>(
    "SELECT app.record_inspected_copy($1, $2) AS noted",
    [entryId, placeId],
  );
  return rows[0]!.noted;
}

export type InspectedArea = {
  id: string;
  workspaceId: string;
  member: { id: string; name: string } | null;
  /** The projects in the area, by name. */
  projects: { id: string; name: string }[];
  /** The pages of the area itself in the order of their tree level. */
  pages: { id: string; parentId: string | null; title: string }[];
};

/** What lies in the inspected area. Null when the inspection is not open or not that of the actor. */
export async function getInspectedArea(
  actor: Actor,
  inspectionId: string,
): Promise<InspectedArea | null> {
  if (!UUID.test(inspectionId)) return null;
  const areaId = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT area_id AS id FROM inspection WHERE id = $1",
      [inspectionId],
    );
    return rows[0]?.id;
  });
  if (!areaId) return null;
  const result = await withInspection(
    actor,
    inspectionId,
    { kind: "area", id: areaId },
    async (client) => {
      const { rows } = await client.query<InspectedArea>(
        `SELECT pe.id, pe.workspace_id AS "workspaceId",
                (SELECT json_build_object('id', u.id, 'name', u.name) FROM auth_user u WHERE u.id = pe.owner_id) AS member,
                COALESCE((SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY lower(p.name), p.id)
                            FROM project p JOIN place pl ON pl.id = p.id WHERE pl.area_id = pe.id), '[]') AS projects,
                COALESCE((SELECT json_agg(json_build_object('id', p.id, 'parentId', p.parent_id, 'title', p.title)
                                          ORDER BY p.position, p.id)
                            FROM page p WHERE p.place_id = pe.id), '[]') AS pages
           FROM personal pe WHERE pe.id = $1`,
        [areaId],
      );
      return rows[0] ?? null;
    },
  );
  return result.status === "open" ? result.value : null;
}
