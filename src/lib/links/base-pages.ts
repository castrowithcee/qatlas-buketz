import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { PagePlace } from "@/lib/pages";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { OVERVIEW_LIMIT, type LinkOverview } from "./overview";
import { UUID } from "./read";

/**
 * The pages that show a base, in the form of its links. Not one of them, as with a file on a page: the
 * page lists it nowhere, and nobody makes or removes such a link by hand. Null when the actor does
 * not see the base.
 */
export function getPagesShowingBase(
  actor: Actor,
  baseId: string,
): Promise<Pick<LinkOverview, "entries" | "hidden" | "more"> | null> {
  if (!UUID.test(baseId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const base = await client.query("SELECT 1 FROM base WHERE id = $1", [
      baseId,
    ]);
    if (!base.rowCount) return null;
    const { rows } = await client.query<{
      id: string;
      title: string;
      symbol: PageSymbol | null;
      place: { kind: PagePlace["kind"]; id: string; name: string };
    }>(
      `SELECT p.id, p.title, ${pageSymbolSql("p.id")} AS symbol,
              json_build_object('kind', pl.kind, 'id', pl.id,
                'name', COALESCE(pr.name, ts.name, app.personal_name(pl.id), '')) AS place
         FROM page_base_usage u
         JOIN page p ON p.id = u.page_id AND p.deleted_at IS NULL
         JOIN place pl ON pl.id = p.place_id
         LEFT JOIN project pr ON pr.id = pl.id
         LEFT JOIN teamspace ts ON ts.id = pl.id
        WHERE u.base_id = $1
        ORDER BY lower(p.title), p.id LIMIT $2`,
      [baseId, OVERVIEW_LIMIT + 1],
    );
    const hidden = await client.query<{ count: number }>(
      "SELECT app.count_hidden_base_pages($1) AS count",
      [baseId],
    );
    return {
      entries: rows.slice(0, OVERVIEW_LIMIT).map((row) => ({
        ...row,
        symbol: pageSymbol(row.symbol),
        kind: "page",
        shortId: null,
        manual: false,
        named: { in: "other", heading: null },
        picture: null,
        table: null,
        projectId: null,
        status: null,
      })),
      hidden: hidden.rows[0]!.count,
      more: rows.length > OVERVIEW_LIMIT,
    };
  });
}
