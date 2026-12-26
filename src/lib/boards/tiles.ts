import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { LastChange } from "@/lib/pages";
import { clientHasPlacePermission } from "@/lib/permissions";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { instant, personSql } from "@/lib/tasks/sql";
import { guestSql, type BoardActor } from "./actors";
import { SEES_HISTORY, seesPastSql, UUID, type BoardPlace } from "./read";

/** A board as the lists of the interface show it. */
export type BoardTile = {
  id: string;
  name: string;
  version: number;
  /** Of the content. */
  revision: number;
  symbol: PageSymbol | null;
  /** Whether the account manages its place, which lets it give guests a link. */
  canShare: boolean;
  /** Whether there is a history for the account, also where who made the last change stays hidden. */
  seesHistory: boolean;
  /** Of the board or its content. Who and at what time only with project.history. */
  lastChange: Omit<LastChange, "by"> & { by: BoardActor | null };
};

const RIGHTS = `b.place_id IN (SELECT app.places_with_permission('project.manage')) AS "canShare",
  ${SEES_HISTORY} AS "seesHistory"`;

// The log of the content can be cleared up to a checkpoint, which then still says when it was.
const LAST_CHANGE = `(
  SELECT json_build_object(
           'on', to_char(l.at AT TIME ZONE CASE WHEN x.history THEN $2 ELSE 'UTC' END,
                         'YYYY-MM-DD'),
           'at', CASE WHEN x.history THEN ${instant("l.at")} END,
           'by', CASE WHEN x.history AND l.guest IS NOT NULL THEN ${guestSql("l.guest")}
                      WHEN x.history AND l.account IS NOT NULL THEN json_build_object(
                   'type', CASE WHEN l.token IS NULL THEN 'account' ELSE 'agent' END,
                   'tokenName', (SELECT k.name FROM api_token k WHERE k.id = l.token),
                   'account', ${personSql("l.account")}) END)
    FROM (
      (SELECT c.created_at AS at, c.created_by AS account, c.created_by_token AS token,
              c.guest_name AS guest
         FROM board_change c WHERE c.board_id = b.id ORDER BY c.revision DESC LIMIT 1)
      UNION ALL
      SELECT s.created_at, NULL, NULL, NULL FROM board_state s
       WHERE s.board_id = b.id AND s.revision = h.state_revision AND h.revision > 0
         AND NOT EXISTS (SELECT 1 FROM board_change c
                          WHERE c.board_id = b.id AND c.revision = h.revision)
      UNION ALL
      SELECT b.updated_at, b.updated_by, b.updated_by_token, NULL
       ORDER BY at DESC LIMIT 1) l
   CROSS JOIN LATERAL (
     SELECT ${seesPastSql("l.at")} AS history OFFSET 0) x)`;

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
              ${RIGHTS}, ${LAST_CHANGE} AS "lastChange"
         FROM board b JOIN board_head h ON h.board_id = b.id
        WHERE b.place_id = $1
        ORDER BY b.name_key, b.id`,
      [id, zone],
    );
    return rows.map((row) => ({ ...row, symbol: pageSymbol(row.symbol) }));
  });
}

export type BoardSort = "changed" | "name";

/** A board in a list over several places. */
export type PlacedBoardTile = BoardTile & { placeId: string };

export type WorkspaceBoards = {
  items: PlacedBoardTile[];
  /** Whether more follow. */
  more: boolean;
  /** All places with a board that the actor sees, whatever is filtered. */
  placeIds: string[];
};

// When LAST_CHANGE was. Where its time is not shown, only its day counts.
const CHANGED_AT = `(
  SELECT CASE WHEN ${seesPastSql("l.at")}
              THEN l.at ELSE date_trunc('day', l.at, 'UTC') END
    FROM (SELECT GREATEST(
            b.updated_at,
            (SELECT c.created_at FROM board_change c
              WHERE c.board_id = b.id ORDER BY c.revision DESC LIMIT 1),
            (SELECT s.created_at FROM board_state s
              WHERE s.board_id = b.id AND s.revision = h.state_revision AND h.revision > 0))
          AS at) l)`;

const ORDERS: Record<BoardSort, string> = {
  changed: `${CHANGED_AT} DESC, b.name_key, b.id`,
  name: "b.name_key, b.id",
};

/**
 * The boards of all places of a workspace that the actor sees, a part of them; null when it does not
 * see the workspace. The policies of the database leave out the deleted and the unseen ones.
 */
export function listAllBoardTiles(
  actor: Actor,
  workspaceId: string,
  input: {
    /** Null: of all places. */
    placeIds: string[] | null;
    sort: BoardSort;
    limit: number;
    offset: number;
  },
  zone = "UTC",
): Promise<WorkspaceBoards | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    // An instance admin sees the row of a deleted one too.
    const seen = await client.query(
      "SELECT 1 FROM workspace WHERE id = $1 AND NOT app.is_workspace_deleted(id)",
      [workspaceId],
    );
    if (!seen.rowCount) return null;
    const places = await client.query<{ id: string }>(
      "SELECT DISTINCT place_id AS id FROM board WHERE workspace_id = $1",
      [workspaceId],
    );
    // One extra row tells whether another part follows.
    const { rows } = await client.query<PlacedBoardTile>(
      `WITH part AS MATERIALIZED (
         SELECT b.id, row_number() OVER (ORDER BY ${ORDERS[input.sort]}) AS position
           FROM board b JOIN board_head h ON h.board_id = b.id
          WHERE b.workspace_id = $1
            AND ($3::uuid[] IS NULL OR b.place_id = ANY($3))
          ORDER BY position LIMIT $4 OFFSET $5)
       SELECT b.id, b.place_id AS "placeId", b.name, b.version, h.revision,
              ${pageSymbolSql("b.id")} AS symbol, ${RIGHTS}, ${LAST_CHANGE} AS "lastChange"
         FROM part JOIN board b ON b.id = part.id
         JOIN board_head h ON h.board_id = b.id
        ORDER BY part.position`,
      [
        workspaceId,
        zone,
        input.placeIds?.filter((id) => UUID.test(id)) ?? null,
        input.limit + 1,
        input.offset,
      ],
    );
    return {
      items: rows
        .slice(0, input.limit)
        .map((row) => ({ ...row, symbol: pageSymbol(row.symbol) })),
      more: rows.length > input.limit,
      placeIds: places.rows.map(({ id }) => id),
    };
  });
}
