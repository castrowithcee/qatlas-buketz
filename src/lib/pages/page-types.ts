import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  changeCatalogEntry,
  createCatalogEntry,
  type CatalogEntry,
  type CatalogEntryChange,
  type CatalogPage,
  type CatalogPageCursor,
  type ChangeEntryResult,
  type CreateEntryResult,
} from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";

/**
 * Page types as the API still speaks of them, although a page has labels instead. All of it is deprecated and goes
 * together with app.page_type.
 *
 * Every label counts as a type, with the id of the type it once was, or its own. The type that every workspace came
 * with is no label: pages without any have it. In a workspace that came without one, PLAIN_TYPE stands for it, so that older
 * clients find in every workspace a type to choose and on every page one to read.
 */
export const PLAIN_TYPE = {
  id: "00000000-0000-0000-0000-000000000000",
  name: "Notiz",
} as const;
const PLAIN_ID = `'${PLAIN_TYPE.id}'::uuid`;
/** Whether PLAIN_TYPE stands for the pages without a label of this workspace, as SQL. */
const lacksPlainType = (workspaceId: string) =>
  `NOT EXISTS (SELECT 1 FROM page_type o WHERE o.workspace_id = ${workspaceId} AND o.label_id IS NULL)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ID_OF_LABEL = `COALESCE(
  (SELECT t.id FROM page_type t WHERE t.label_id = l.id ORDER BY t.created_at, t.id LIMIT 1), l.id)`;

/** The type of what has these labels, both as SQL: the first one in the order of the catalog. */
export const typeSql = (
  workspaceId: string,
  labelIds: string,
  field: "id" | "name" = "id",
) => `COALESCE(
  (SELECT ${field === "id" ? ID_OF_LABEL : "l.name"} FROM label l
    WHERE l.id = ANY (${labelIds}) ORDER BY l.position, l.id LIMIT 1),
  (SELECT t.${field} FROM page_type t WHERE t.workspace_id = ${workspaceId} AND t.label_id IS NULL
    ORDER BY t.created_at, t.id LIMIT 1), ${field === "id" ? PLAIN_ID : `'${PLAIN_TYPE.name}'`})`;

/** All types of a workspace as a table, the one without a label in front. */
export const pageTypesSql = (workspaceId: string) => `(
  SELECT t.id, t.name, t.active, t.version,
         (SELECT COALESCE(min(l.position), 0) - 1 FROM label l WHERE l.workspace_id = ${workspaceId}) AS position
    FROM (SELECT o.id, o.name, o.active, o.version FROM page_type o
           WHERE o.workspace_id = ${workspaceId} AND o.label_id IS NULL
           UNION ALL
          SELECT ${PLAIN_ID}, '${PLAIN_TYPE.name}', true, 1 WHERE ${lacksPlainType(workspaceId)}) t
  UNION ALL
  SELECT ${ID_OF_LABEL}, l.name, l.active, l.version, l.position
    FROM label l WHERE l.workspace_id = ${workspaceId})`;

/** The labels, as SQL, that a type stands for: that of an import from before pages had labels. */
export const legacyLabelsSql = (typeId: string) => `ARRAY(
  SELECT l.id FROM label l
   WHERE l.id = COALESCE((SELECT was.label_id FROM page_type was WHERE was.id = ${typeId}), ${typeId}))`;

/** The page types of a workspace with the label each one became, the oldest first, and PLAIN_TYPE. */
export async function selectLegacyTypes(
  client: PoolClient,
  workspaceId: string,
): Promise<{ id: string; label: string | null }[]> {
  const { rows } = await client.query<{ id: string; label: string | null }>(
    `SELECT t.id, t.label_id AS label FROM page_type t WHERE t.workspace_id = $1 ORDER BY t.created_at, t.id`,
    [workspaceId],
  );
  return [...rows, { id: PLAIN_TYPE.id, label: null }];
}

type PageType = { id: string; label: string | null; active: boolean };

/** Those of the ids that name a type of the workspace, by id. */
async function selectTypes(
  client: PoolClient,
  workspaceId: string,
  ids: string[],
): Promise<Map<string, PageType>> {
  const { rows } = await client.query<PageType>(
    `SELECT t.id, t.label_id AS label, COALESCE(l.active, t.active) AS active
       FROM page_type t LEFT JOIN label l ON l.id = t.label_id
      WHERE t.workspace_id = $1 AND t.id = ANY ($2::uuid[])
      UNION ALL
     SELECT l.id, l.id, l.active FROM label l WHERE l.workspace_id = $1 AND l.id = ANY ($2::uuid[])
      UNION ALL
     SELECT ${PLAIN_ID}, NULL, true WHERE ${PLAIN_ID} = ANY ($2::uuid[]) AND ${lacksPlainType("$1::uuid")}`,
    [workspaceId, ids.filter((id) => UUID.test(id))],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * The labels of a page that gets this type, from those it has now in the order of the catalog: the one that was its
 * type gives way, all others stay. Nothing changes when the page has the label already. Null for a type that cannot be
 * chosen, unless the page has it already. The type null is none, which only takes that label away.
 */
export async function labelsWithType(
  client: PoolClient,
  workspaceId: string,
  labels: string[],
  type: string | null,
): Promise<string[] | null> {
  const [current = null, ...others] = labels;
  if (type === null) return others;
  const id = type.toLowerCase();
  const found = (await selectTypes(client, workspaceId, [id])).get(id);
  if (!found) return null;
  if (found.label === current) return labels;
  if (found.label !== null && labels.includes(found.label)) return labels;
  if (!found.active) return null;
  return found.label === null ? others : [...others, found.label];
}

export async function isActiveType(
  client: PoolClient,
  workspaceId: string,
  type: string,
): Promise<boolean> {
  const id = type.toLowerCase();
  return (
    (await selectTypes(client, workspaceId, [id])).get(id)?.active === true
  );
}

/**
 * The labels of these types in the workspace of a place, as a filter: null for that of pages without any. Unknown
 * ones are left out.
 */
export async function labelsOfTypes(
  client: PoolClient,
  placeId: string,
  types: string[],
): Promise<(string | null)[]> {
  const { rows } = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM place WHERE id = $1`,
    [placeId],
  );
  const found = await selectTypes(client, rows[0]!.workspaceId, types);
  return [...found.values()].map(({ label }) => label);
}

/**
 * These types in all workspaces at once, as a filter of the search: the labels they became, and the workspaces whose
 * type of pages without a label is among them. Unknown ones are left out.
 */
export async function searchedTypes(
  client: PoolClient,
  types: string[],
): Promise<{ typeLabels: string[]; untypedIn: string[] }> {
  const { rows } = await client.query<{
    label: string | null;
    workspaceId: string;
  }>(
    `SELECT t.label_id AS label, t.workspace_id AS "workspaceId" FROM page_type t WHERE t.id = ANY ($1::uuid[])
      UNION ALL
     SELECT l.id, l.workspace_id FROM label l WHERE l.id = ANY ($1::uuid[])
      UNION ALL
     SELECT NULL, w.id FROM workspace w WHERE ${PLAIN_ID} = ANY ($1::uuid[]) AND ${lacksPlainType("w.id")}`,
    [types.filter((id) => UUID.test(id))],
  );
  return {
    typeLabels: rows.flatMap(({ label }) => label ?? []),
    untypedIn: rows.flatMap((row) =>
      row.label === null ? row.workspaceId : [],
    ),
  };
}

/** The types of a workspace like a catalog; null when the actor is no member or its token does not reach it. */
export function listPageTypes(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: CatalogPageCursor | null },
): Promise<CatalogPage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]?.allowed) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<CatalogEntry & { key: string }>(
      `SELECT c.id, c.name, c.active, c.version, c.position::text AS key
         FROM ${pageTypesSql("$1::uuid")} c
        WHERE $2::numeric IS NULL OR (c.position, c.id) > ($2::numeric, $3::uuid)
        ORDER BY c.position, c.id
        LIMIT $4`,
      [
        workspaceId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      items: items.map(({ id, name, active, version }) => ({
        ...{ id, name, active, version },
      })),
      next:
        last && rows.length > input.limit
          ? { position: last.key, id: last.id }
          : null,
    };
  });
}

/** The names of all types of a workspace by id, inactive ones too. */
export async function pageTypeNames(
  actor: Actor,
  workspaceId: string,
): Promise<Map<string, string>> {
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ id: string; name: string }>(
      `SELECT c.id, c.name FROM ${pageTypesSql("$1::uuid")} c`,
      [workspaceId],
    ),
  );
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/** Adds a label. */
export async function createPageType(
  actor: Actor,
  workspaceId: string,
  name: string,
): Promise<CreateEntryResult> {
  const result = await createCatalogEntry(actor, workspaceId, {
    catalog: "labels",
    name,
    color: "gray",
  });
  return result.status === "created"
    ? { ...result, entry: asType(result.entry, result.entry.id) }
    : result;
}

/** Changes the label, or the type itself when it is none. */
export async function changePageType(
  actor: Actor,
  workspaceId: string,
  typeId: string,
  change: Pick<CatalogEntryChange, "version" | "name" | "active" | "after">,
): Promise<ChangeEntryResult> {
  const id = typeId.toLowerCase();
  const behind = change.after?.toLowerCase();
  const found = await withActingAccount(actor, (client) =>
    selectTypes(client, workspaceId, behind ? [id, behind] : [id]),
  );
  const label = found.has(id) ? found.get(id)!.label : id;
  if (label === null) {
    // It always stands in front, so its place in the order is no change.
    const { version, name, active } = change;
    const own = { version, name, active };
    return changeCatalogEntry(actor, workspaceId, "page-types", id, own);
  }
  const after =
    behind && found.has(behind) ? found.get(behind)!.label : change.after;
  const result = await changeCatalogEntry(actor, workspaceId, "labels", label, {
    ...change,
    after,
  });
  return result.status === "changed"
    ? { ...result, entry: asType(result.entry, id) }
    : result;
}

const asType = (
  { name, active, version }: CatalogEntry,
  id: string,
): CatalogEntry => ({ id, name, active, version });
