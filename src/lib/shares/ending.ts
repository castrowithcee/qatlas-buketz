import type { PoolClient } from "pg";
import { selectShares, type PageShare } from "./shared";

/** What a page and those below it lose in shares by going to another place. */
export type EndingShares = {
  total: number;
  /**
   * All of them for a person who manages the place, empty for everybody else. Those of a page above
   * end only for the pages that leave.
   */
  shares: PageShare[];
};
export const NO_ENDING_SHARES: EndingShares = { total: 0, shares: [] };

/** `pageIds` are the pages that go, the topmost ones among them. The actor has to edit there. */
export async function selectEndingShares(
  client: PoolClient,
  topIds: string[],
  pageIds: string[],
): Promise<EndingShares> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT e.id FROM unnest($1::uuid[]) AS t (id)
      CROSS JOIN LATERAL app.shares_ending(t.id, $2::uuid[]) AS e (id)`,
    [topIds, pageIds],
  );
  if (rows.length === 0) return NO_ENDING_SHARES;
  return {
    total: rows.length,
    shares: await selectShares(client, "s.id = ANY ($1::uuid[])", [
      rows.map(({ id }) => id),
    ]),
  };
}

/** All shares of the places, which the actor manages. Those of a page in the trash only count. */
export async function selectPlaceShares(
  client: PoolClient,
  placeIds: string[],
): Promise<EndingShares> {
  const { rows } = await client.query<{ total: number }>(
    "SELECT count(*)::integer AS total FROM page_share WHERE place_id = ANY ($1::uuid[])",
    [placeIds],
  );
  return {
    total: rows[0]!.total,
    shares: await selectShares(client, "s.place_id = ANY ($1::uuid[])", [
      placeIds,
    ]),
  };
}
