import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { pageSymbol } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";

/** Not part of the index of this module: only the editor of a page asks for it. */

export type AppHit = {
  kind: "app";
  id: string;
  title: string;
  symbol: PageSymbol | null;
};

const LIMIT = 10;

/**
 * The published apps that a page can show: those in its workspace that the actor may open, by name and with a text only
 * those with that in it. Null when the actor does not see the page.
 */
export function findAppsForPage(
  actor: Actor,
  pageId: string,
  text: string,
): Promise<AppHit[] | null> {
  return withActingAccount(actor, async (client) => {
    const page = await client.query<{ placeId: string }>(
      `SELECT place_id AS "placeId" FROM page WHERE id = $1`,
      [pageId],
    );
    if (!page.rows[0]) return null;
    const { rows } = await client.query<{
      id: string;
      name: string;
      icon: string | null;
      color: string | null;
    }>(
      "SELECT id, name, icon, color FROM app.apps_on_page($1, NULL, NULLIF($2, ''), $3)",
      [page.rows[0].placeId, text.trim(), LIMIT],
    );
    return rows.map(({ id, name, icon, color }) => ({
      kind: "app",
      id,
      title: name,
      symbol: pageSymbol({ icon, color, imageId: null }),
    }));
  });
}
