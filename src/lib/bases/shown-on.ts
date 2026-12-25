import type { PoolClient } from "pg";

/**
 * Where a base or a table of it is shown on pages, which its deletion ends. Pages in personal areas are
 * left out of everything.
 */
export type ShownOn = {
  pageCount: number;
  /** The first of those that the actor sees. */
  pages: { id: string; title: string }[];
  /** Of all the ones that the actor does not see. */
  hiddenPageCount: number;
  /** How often it is shown to everybody by a public link. None of these comes back with a restoration. */
  publicCount: number;
};

const NAMED = 10;

/** Needs project.manage in the base. */
export async function selectShownOn(
  client: PoolClient,
  baseId: string,
  tableId: string | null,
): Promise<ShownOn> {
  const { rows } = await client.query<{ ids: string[]; publicCount: number }>(
    `SELECT pages AS ids, public_count AS "publicCount" FROM app.base_deletion_pages($1, $2)`,
    [baseId, tableId],
  );
  const { ids, publicCount } = rows[0] ?? { ids: [], publicCount: 0 };
  const { rows: seen } = await client.query<ShownOn["pages"][number]>(
    `SELECT id, title FROM page WHERE id = ANY ($1::uuid[]) ORDER BY lower(title), id`,
    [ids],
  );
  return {
    pageCount: ids.length,
    pages: seen.slice(0, NAMED),
    hiddenPageCount: ids.length - seen.length,
    publicCount,
  };
}
