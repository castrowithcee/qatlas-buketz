import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { search } from "@/lib/search";
import type { PageSymbol } from "@/lib/symbols/rules";
import { UUID } from "./read";

/** Not part of the index of this module, because the search needs it. */

export type EmbedPage = {
  kind: "page";
  id: string;
  title: string;
  symbol: PageSymbol | null;
  /** Name of its place. */
  place: string;
};

const LIMIT = 10;

/**
 * The pages of a workspace that the actor may edit in their place, by title. Without a text those that
 * changed last.
 */
export async function findPagesToEdit(
  actor: Actor,
  workspaceId: string,
  text: string,
): Promise<EmbedPage[]> {
  if (!UUID.test(workspaceId)) return [];
  const places = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM place
        WHERE workspace_id = $1 AND id IN (SELECT app.places_with_permission('project.edit'))`,
      [workspaceId],
    );
    return rows.map(({ id }) => id);
  });
  if (places.length === 0) return [];
  const { items } = await search(actor, {
    text,
    filter: {
      workspace: [workspaceId],
      place: places,
      kind: ["page"],
      titleOnly: true,
      shared: false,
    },
    limit: LIMIT,
    after: null,
    counts: false,
  });
  return items.map(({ id, title, symbol, place }) => ({
    kind: "page",
    id,
    title,
    symbol,
    place: place!.name,
  }));
}
