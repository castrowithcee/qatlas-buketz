import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { LastChange } from "@/lib/pages";
import { clientHasPlacePermission } from "@/lib/permissions";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { instant, personSql } from "@/lib/tasks/sql";
import { UUID, type BoardPlace } from "./read";

/** A board as the lists of the interface show it. */
export type BoardTile = {
  id: string;
  name: string;
  version: number;
  /** Of the content. */
  revision: number;
  symbol: PageSymbol | null;
  /** Of the board or its content. Who and at what time only with project.history. */
  lastChange: LastChange;
};

// The log of the content can be cleared up to a checkpoint, which then still says when it was.
const LAST_CHANGE = `(
  SELECT json_build_object(
           'on', to_char(l.at AT TIME ZONE CASE WHEN x.history THEN $2 ELSE 'UTC' END,
                         'YYYY-MM-DD'),
           'at', CASE WHEN x.history THEN ${instant("l.at")} END,
           'by', CASE WHEN x.history AND l.account IS NOT NULL THEN json_build_object(
                   'type', CASE WHEN l.token IS NULL THEN 'account' ELSE 'agent' END,
                   'tokenName', (SELECT k.name FROM api_token k WHERE k.id = l.token),
                   'account', ${personSql("l.account")}) END)
    FROM (
      (SELECT c.created_at AS at, c.created_by AS account, c.created_by_token AS token
         FROM board_change c WHERE c.board_id = b.id ORDER BY c.revision DESC LIMIT 1)
      UNION ALL
      SELECT s.created_at, NULL, NULL FROM board_state s
       WHERE s.board_id = b.id AND s.revision = h.state_revision AND h.revision > 0
         AND NOT EXISTS (SELECT 1 FROM board_change c
                          WHERE c.board_id = b.id AND c.revision = h.revision)
      UNION ALL
      SELECT b.updated_at, b.updated_by, b.updated_by_token
       ORDER BY at DESC LIMIT 1) l
   CROSS JOIN LATERAL (
     SELECT b.place_id IN (SELECT app.places_with_permission('project.history')) AS history) x)`;

/**
 * All boards of a place by name; null when the actor does not see it. `zone`: the time zone of the
 * dates.
 */
export function listBoardTiles(
  actor: Actor,
  place: BoardPlace,
  zone = "UTC",
): Promise<BoardTile[] | null> {
  if (!UUID.test(place.id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { kind, id } = place;
    if (!(await clientHasPlacePermission(client, kind, id, "project.view"))) {
      return null;
    }
    // shortcut: all at once, in parts once a place holds hundreds of boards.
    const { rows } = await client.query<BoardTile>(
      `SELECT b.id, b.name, b.version, h.revision, ${pageSymbolSql("b.id")} AS symbol,
              ${LAST_CHANGE} AS "lastChange"
         FROM board b JOIN board_head h ON h.board_id = b.id
        WHERE b.place_id = $1
        ORDER BY b.name_key, b.id`,
      [id, zone],
    );
    return rows.map((row) => ({ ...row, symbol: pageSymbol(row.symbol) }));
  });
}
