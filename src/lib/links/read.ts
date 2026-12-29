import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  isPrivateTaskSql,
  PRIVATE_PLACES,
  type ExportScope,
} from "@/lib/places/private";
import { shortIdSql } from "@/lib/tasks/short-id";
import type { LinkKind } from "./address";

/**
 * The links of an object at both ends. Row level security shows those whose two ends the actor sees;
 * of the others it learns the number.
 */

export type LinkDirection = "incoming" | "outgoing";
export type LinkOrigin = "manual" | "text" | "description";
export type Link = {
  /** Outgoing: this object names the other one, or the link was made at it. */
  direction: LinkDirection;
  origin: LinkOrigin;
  kind: LinkKind;
  id: string;
  /** Of an entry of a base its name, empty when it has none. */
  title: string;
  /** Of a task alone. */
  shortId: string | null;
};
export type LinkCursor = Pick<Link, "direction" | "origin" | "kind" | "id">;
export type LinkList = {
  items: Link[];
  /** Entries whose other end the actor does not see. */
  hidden: number;
  next: LinkCursor | null;
};

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sees the object, one in the trash not. */
const VISIBLE_SQL: Record<LinkKind, string> = {
  page: "SELECT 1 FROM page WHERE id = $1 AND deleted_at IS NULL",
  task: "SELECT 1 FROM task WHERE id = $1 AND deleted_at IS NULL",
  project: "SELECT 1 FROM project WHERE id = $1",
  board: "SELECT 1 FROM board WHERE id = $1 AND deleted_at IS NULL",
  teamspace: "SELECT 1 FROM teamspace WHERE id = $1",
  base_entry: "SELECT 1 WHERE app.sees_base_entry($1)",
};

/**
 * SQL for the links of an object, whose kind and id are the given SQL expressions: a row per
 * direction, origin and other end.
 */
export const linkEntriesSql = (kind: string, id: string) =>
  `SELECT 'outgoing' AS direction, origin, target_kind AS kind, target_id AS id FROM link_end
    WHERE source_kind = ${kind} AND source_id = ${id}
   UNION
   SELECT 'incoming', origin, source_kind, source_id FROM link_end
    WHERE target_kind = ${kind} AND target_id = ${id}`;

/** The other end lies in a personal area, its projects or a base, which are no part of an export of the workspace. */
const PRIVATE_END = `CASE e.kind
  WHEN 'page' THEN EXISTS (SELECT 1 FROM page x WHERE x.id = e.id AND x.place_id IN (${PRIVATE_PLACES}))
  WHEN 'board' THEN EXISTS (SELECT 1 FROM board x WHERE x.id = e.id AND x.place_id IN (${PRIVATE_PLACES}))
  WHEN 'project' THEN e.id IN (${PRIVATE_PLACES})
  WHEN 'teamspace' THEN false
  WHEN 'base_entry' THEN true
  ELSE ${isPrivateTaskSql("e.id")} END`;

/**
 * As linkEntriesSql, without the ends in personal areas and bases, not even those that the actor sees. An export
 * of the own area names every end that the actor sees.
 */
export const exportedLinksSql = (
  kind: string,
  id: string,
  scope: ExportScope = "team",
) =>
  scope === "own"
    ? linkEntriesSql(kind, id)
    : `SELECT * FROM (${linkEntriesSql(kind, id)}) e WHERE NOT (${PRIVATE_END})`;

/** SQL for the number of further links; what is private and names the object is not counted. */
export const exportedHiddenLinksSql = (
  kind: string,
  id: string,
  scope: ExportScope = "team",
) =>
  scope === "own"
    ? `app.count_hidden_links(${kind}, ${id})`
    : `(app.count_hidden_links(${kind}, ${id}) + (
     SELECT count(*) FROM (${linkEntriesSql(kind, id)}) e
      WHERE e.direction = 'outgoing' AND ${PRIVATE_END}))::integer`;

export async function selectLinks(
  client: PoolClient,
  kind: LinkKind,
  id: string,
  { limit, after }: { limit: number; after: LinkCursor | null },
): Promise<LinkList> {
  const { rows } = await client.query<Link>(
    `WITH entries (direction, origin, kind, id) AS (
       ${linkEntriesSql("$1", "$2")}
     )
     SELECT e.direction, e.origin, e.kind, e.id,
            COALESCE(p.title, t.title, pr.name, b.name, ts.name, (
              SELECT app.base_entry_name(f.id, f.type, be.doc, f.conversion_id, be.converted) #>> '{}' FROM base_field f
               WHERE f.table_id = be.table_id ORDER BY f.position, f.id LIMIT 1), '') AS title,
            CASE WHEN t.id IS NOT NULL THEN ${shortIdSql("t.id")} END AS "shortId"
       FROM entries e
       LEFT JOIN page p ON e.kind = 'page' AND p.id = e.id AND p.deleted_at IS NULL
       LEFT JOIN task t ON e.kind = 'task' AND t.id = e.id AND t.deleted_at IS NULL
       LEFT JOIN project pr ON e.kind = 'project' AND pr.id = e.id
       LEFT JOIN board b ON e.kind = 'board' AND b.id = e.id AND b.deleted_at IS NULL
       LEFT JOIN teamspace ts ON e.kind = 'teamspace' AND ts.id = e.id
       LEFT JOIN base_entry be ON e.kind = 'base_entry' AND be.id = e.id
      WHERE COALESCE(p.id, t.id, pr.id, b.id, ts.id, be.id) IS NOT NULL
        AND ($3::text IS NULL OR (e.direction, e.origin, e.kind, e.id) > ($3, $4, $5, $6::uuid))
      ORDER BY e.direction, e.origin, e.kind, e.id
      LIMIT $7`,
    [
      kind,
      id,
      after?.direction ?? null,
      after?.origin ?? null,
      after?.kind ?? null,
      after?.id ?? null,
      limit + 1,
    ],
  );
  const hidden = await client.query<{ count: number }>(
    "SELECT app.count_hidden_links($1, $2) AS count",
    [kind, id],
  );
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    hidden: hidden.rows[0]!.count,
    next:
      last && rows.length > limit
        ? {
            direction: last.direction,
            origin: last.origin,
            kind: last.kind,
            id: last.id,
          }
        : null,
  };
}

export async function seesObject(
  client: PoolClient,
  kind: LinkKind,
  id: string,
): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const { rows } = await client.query(VISIBLE_SQL[kind], [id]);
  return rows.length === 1;
}

/** Null when the actor does not see the object. */
export function listLinks(
  actor: Actor,
  kind: LinkKind,
  id: string,
  input: { limit: number; after: LinkCursor | null },
): Promise<LinkList | null> {
  return withActingAccount(actor, async (client) =>
    (await seesObject(client, kind, id))
      ? selectLinks(client, kind, id.toLowerCase(), input)
      : null,
  );
}
