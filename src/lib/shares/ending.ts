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

/** `pageIds` are the pages that go, the topmost one among them. The actor has to edit there. */
export async function selectEndingShares(
  client: PoolClient,
  topId: string,
  pageIds: string[],
): Promise<EndingShares> {
  const { rows } = await client.query<{ total: number }>(
    "SELECT count(*)::integer AS total FROM app.shares_ending($1::uuid, $2::uuid[])",
    [topId, pageIds],
  );
  const { total } = rows[0]!;
  if (total === 0) return NO_ENDING_SHARES;
  return {
    total,
    shares: await selectShares(
      client,
      "s.id IN (SELECT app.shares_ending($1::uuid, $2::uuid[]))",
      [topId, pageIds],
    ),
  };
}
