import type { PoolClient } from "pg";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The position directly behind another row (null: at the front) among the rows of one owner, for
 * tables with a numeric column position. Null when the other row is the moved one itself or does
 * not belong to the owner. Only the moved row changes, and halving a numeric by multiplying stays
 * exact, so there is always room in between. Call it under a lock that serializes the order. Table,
 * owner column and the condition that narrows the owner's rows are part of the SQL text and must be
 * constants.
 */
export async function positionBehind(
  client: Pick<PoolClient, "query">,
  order: {
    table: string;
    ownerColumn: string;
    ownerId: string;
    condition?: string;
  },
  movedId: string,
  otherId: string | null,
): Promise<string | null> {
  if (otherId === movedId) return null;
  const { table, ownerColumn, ownerId, condition } = order;
  const owned = `${ownerColumn} = $1${condition ? ` AND ${condition}` : ""}`;
  let previous: string | null = null;
  if (otherId !== null) {
    if (!UUID.test(otherId)) return null;
    const other = await client.query<{ position: string }>(
      `SELECT position::text AS position FROM ${table} WHERE ${owned} AND id = $2`,
      [ownerId, otherId],
    );
    if (!other.rows[0]) return null;
    previous = other.rows[0].position;
  }
  const result = await client.query<{ position: string }>(
    `SELECT (CASE WHEN min(position) IS NULL THEN COALESCE($3::numeric, 0) + 1
                  WHEN $3::numeric IS NULL THEN min(position) - 1
                  ELSE (min(position) + $3::numeric) * 0.5 END)::text AS position
       FROM ${table}
      WHERE ${owned} AND id <> $2
        AND ($3::numeric IS NULL OR position > $3::numeric)`,
    [ownerId, movedId, previous],
  );
  return result.rows[0]!.position;
}
