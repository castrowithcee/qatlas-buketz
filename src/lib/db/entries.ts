import type { PoolClient } from "pg";

/** Where a page of entries of several objects ended: the owner of the last one and its key there. */
export type EntryCursor = { owner: string; key: string[] };
export type EntryPage<T> = {
  /** Owner by owner, in the order of the ids that were asked for. */
  items: { owner: string; entry: T }[];
  next: EntryCursor | null;
};
export type EntryInput = { limit: number; after: EntryCursor | null };

/**
 * Entries that belong to objects of one kind, such as the comments of tasks, owner by owner.
 * ownerIds in ascending order. Limited over all of them, so neither many owners nor one with many
 * entries makes a page large.
 */
export async function selectEntries<Row extends object>(
  client: PoolClient,
  ownerIds: string[],
  { limit, after }: EntryInput,
  source: {
    columns: string;
    from: string;
    /** The column with the id of the owner. */
    ownerId: string;
    /** Column and type of what orders the entries of an owner, as its index does. */
    key: [column: string, type: string][];
  },
): Promise<{ rows: (Row & EntryCursor)[]; next: EntryCursor | null }> {
  const { columns, from, ownerId, key } = source;
  const order = key.map(([column]) => column).join(", ");
  const read = async (where: string, values: unknown[], count: number) =>
    (
      await client.query<Row & EntryCursor>(
        `SELECT ${columns}, ${ownerId} AS owner,
                ARRAY[${key.map(([column]) => `${column}::text`).join(", ")}] AS key
           FROM ${from}
          WHERE ${where}
          ORDER BY ${ownerId}, ${order}
          LIMIT ${count}`,
        values,
      )
    ).rows;

  // The rest of one owner and the ones behind it are asked for apart: only with a single one the
  // index leads to the place where the last page ended.
  const rows = after
    ? await read(
        `${ownerId} = $1 AND (${order}) > (${key.map(([, type], i) => `$${i + 2}::${type}`).join(", ")})`,
        [after.owner, ...after.key],
        limit,
      )
    : [];
  const others = after
    ? ownerIds.slice(ownerIds.indexOf(after.owner) + 1)
    : ownerIds;
  if (rows.length < limit && others.length > 0) {
    rows.push(
      ...(await read(
        `${ownerId} = ANY ($1::uuid[])`,
        [others],
        limit - rows.length,
      )),
    );
  }
  const last = rows.at(-1);
  return {
    rows,
    next:
      last && rows.length === limit
        ? { owner: last.owner, key: last.key }
        : null,
  };
}
