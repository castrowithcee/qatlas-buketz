import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { search } from "@/lib/search";
import type { PageSymbol } from "@/lib/symbols/rules";
import type { LinkKind, TargetKind } from "./address";
import { seesObject, UUID } from "./read";

/**
 * What can be named or linked from an object: the search for it. Not part of the
 * index of this module, because the search needs the tasks, which need that.
 */

/** Also a base, which a page shows without a link to it. */
export type FoundKind = TargetKind | "base";
export type TargetHit<K extends FoundKind = TargetKind> = {
  kind: K;
  id: string;
  title: string;
  /** Of a task. */
  shortId: string | null;
  symbol: PageSymbol | null;
  /** Name of the project or teamspace, of a base its own. */
  place: string;
  /** Somebody who sees the source does not see this one. A link gives no access. */
  restricted: boolean;
};

export const TARGET_LIMIT = 10;

const WORKSPACE_SQL: Record<LinkKind, string> = {
  page: `SELECT workspace_id AS id FROM page WHERE id = $1`,
  task: `SELECT workspace_id AS id FROM task WHERE id = $1`,
  project: `SELECT workspace_id AS id FROM project WHERE id = $1`,
  board: `SELECT workspace_id AS id FROM board WHERE id = $1`,
  teamspace: `SELECT workspace_id AS id FROM teamspace WHERE id = $1`,
  base_entry: `SELECT workspace_id AS id FROM base_entry WHERE id = $1`,
};

/** The places an object lies in, of objects given as two arrays of kinds and ids. */
const PLACES_SQL = (kinds: string, ids: string) =>
  `SELECT o.kind, o.id, l.place_id
     FROM unnest(${kinds}::text[], ${ids}::uuid[]) AS o (kind, id)
    CROSS JOIN LATERAL (
      SELECT place_id FROM page WHERE o.kind = 'page' AND page.id = o.id
      UNION ALL SELECT project_id FROM task_project WHERE o.kind = 'task' AND task_id = o.id AND grants
      UNION ALL SELECT place_id FROM board WHERE o.kind = 'board' AND board.id = o.id
      UNION ALL SELECT base_id FROM base_entry WHERE o.kind = 'base_entry' AND base_entry.id = o.id
      UNION ALL SELECT o.id WHERE o.kind IN ('project', 'teamspace', 'base')) l`;

/** Null when the actor does not see the source. */
export async function findLinkTargets<K extends FoundKind>(
  actor: Actor,
  source: { kind: LinkKind; id: string },
  input: {
    text: string;
    kinds: K[];
    /** Without a text what changed last, instead of nothing. */
    browse?: boolean;
  },
): Promise<TargetHit<K>[] | null> {
  if (!UUID.test(source.id)) return null;
  const workspaceId = await withActingAccount(actor, async (client) => {
    if (!(await seesObject(client, source.kind, source.id))) return null;
    const { rows } = await client.query<{ id: string }>(
      WORKSPACE_SQL[source.kind],
      [source.id],
    );
    return rows[0]?.id ?? null;
  });
  if (!workspaceId) return null;
  if (!input.text.trim() && !input.browse) return [];
  if (input.kinds.length === 0) return [];
  const found = await search(actor, {
    text: input.text,
    filter: {
      workspace: [workspaceId],
      kind: input.kinds,
      titleOnly: true,
      // Nobody but the actor learns from a link that it has a share.
      shared: false,
    },
    // One more, because the source itself may be among them.
    limit: TARGET_LIMIT + 1,
    after: null,
    counts: false,
  });
  const hits = found.items
    .filter(({ id }) => id !== source.id.toLowerCase())
    .slice(0, TARGET_LIMIT);
  if (hits.length === 0) return [];
  const restricted = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `WITH source AS (
         SELECT DISTINCT a.account
           FROM (${PLACES_SQL("$1", "$2")}) s
          CROSS JOIN LATERAL app.accounts_with_permission(s.place_id, 'project.view') AS a (account)
       ), target AS (${PLACES_SQL("$3", "$4")})
       SELECT DISTINCT t.id FROM target t
        WHERE EXISTS (
          SELECT account FROM source
          EXCEPT
          SELECT a.account FROM target o
           CROSS JOIN LATERAL app.accounts_with_permission(o.place_id, 'project.view') AS a (account)
           WHERE o.id = t.id)`,
      [
        [source.kind],
        [source.id],
        hits.map(({ kind }) => kind),
        hits.map(({ id }) => id),
      ],
    );
    return new Set(rows.map(({ id }) => id));
  });
  return hits.map((hit) => ({
    kind: hit.kind as K,
    id: hit.id,
    title: hit.title,
    shortId: hit.shortId,
    symbol: hit.symbol,
    place: hit.place!.name,
    restricted: restricted.has(hit.id),
  }));
}
