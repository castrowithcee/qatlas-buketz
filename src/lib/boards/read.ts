import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientHasPlacePermission,
  type ContentPlaceKind,
} from "@/lib/permissions";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { instant, utcDate } from "@/lib/tasks/sql";

/**
 * The boards of a place, a project, a teamspace or a personal area. Reading needs project.view,
 * writing project.edit. Who worked when needs project.history, for what is from another place also that
 * of app.sees_object_past.
 */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BoardPlace = { kind: ContentPlaceKind; id: string };

export type Board = {
  id: string;
  /** Of the three only the one of the kind of place the board lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  name: string;
  background: string;
  /** Null for the usual one of the editor. */
  gridSize: number | null;
  gridEnabled: boolean;
  /** Of the content. */
  revision: number;
  /** Raised by every change of the board itself, the trash and back, not by one of its content. */
  version: number;
  /** Calendar date of the last change of the board itself in UTC. */
  updatedOn: string;
  /** Calendar date of the creation in UTC. */
  createdOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdBy: string | null;
  createdByToken: string | null;
  createdAt: string | null;
  updatedBy: string | null;
  updatedByToken: string | null;
  updatedAt: string | null;
};
/** With what is only read when it is asked for. */
export type ListedBoard = Board & { symbol: PageSymbol | null };
export type BoardField = keyof ListedBoard;

/** Whether the actor may see the history of the place that the board `b` is in. */
export const SEES_HISTORY =
  "b.place_id IN (SELECT app.places_with_permission('project.history'))";
/**
 * Whether the actor may know who did something to the board `b` at that time, and when: with that
 * right, unless it happened in another place that keeps it.
 */
export const seesPastSql = (at: string) =>
  `(${SEES_HISTORY} AND app.sees_object_past(b.id, ${at}))`;
const forPast = (at: string, value: string) =>
  `CASE WHEN ${seesPastSql(at)} THEN ${value} END`;

const FIELD_SQL: Record<BoardField, string> = {
  id: "b.id",
  projectId: "CASE WHEN pl.kind = 'project' THEN b.place_id END",
  teamspaceId: "CASE WHEN pl.kind = 'teamspace' THEN b.place_id END",
  personalId: "CASE WHEN pl.kind = 'personal' THEN b.place_id END",
  name: "b.name",
  background: "b.background",
  gridSize: "b.grid_size",
  gridEnabled: "b.grid_enabled",
  revision: "(SELECT h.revision FROM board_head h WHERE h.board_id = b.id)",
  version: "b.version",
  updatedOn: utcDate("b.updated_at"),
  createdOn: utcDate("b.created_at"),
  createdBy: forPast("b.created_at", "b.created_by"),
  createdByToken: forPast("b.created_at", "b.created_by_token"),
  createdAt: forPast("b.created_at", instant("b.created_at")),
  updatedBy: forPast("b.updated_at", "b.updated_by"),
  updatedByToken: forPast("b.updated_at", "b.updated_by_token"),
  updatedAt: forPast("b.updated_at", instant("b.updated_at")),
  symbol: pageSymbolSql("b.id"),
};
const FIELDS = (Object.keys(FIELD_SQL) as BoardField[]).filter(
  (field) => field !== "symbol",
);

const columns = (fields: readonly BoardField[]) =>
  fields.map((field) => `${FIELD_SQL[field]} AS "${field}"`).join(", ");
const TABLES = "board b JOIN place pl ON pl.id = b.place_id";

async function selectBoard(
  client: PoolClient,
  boardId: string,
  fields: readonly BoardField[],
): Promise<Partial<Board> | null> {
  const { rows } = await client.query<Partial<Board>>(
    `SELECT ${columns(fields)} FROM ${TABLES} WHERE b.id = $1`,
    [boardId],
  );
  return rows[0] ?? null;
}

/** All fields of a board that is known to be there. */
export const readBoard = async (client: PoolClient, boardId: string) =>
  (await selectBoard(client, boardId, FIELDS)) as Board;

/** The named fields of a board; null when the actor does not see its place. */
export function getBoard(
  actor: Actor,
  boardId: string,
  fields: readonly BoardField[] = FIELDS,
): Promise<Partial<Board> | null> {
  if (!UUID.test(boardId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectBoard(client, boardId, fields),
  );
}

/** Sort key of the last entry of a page: the start of its name in lower case. */
export type BoardCursor = { name: string; id: string };
type BoardListInput = {
  limit: number;
  after: BoardCursor | null;
  fields: readonly BoardField[];
};
export type BoardPage = {
  items: Partial<ListedBoard>[];
  /** Where the next page starts; null on the last page. */
  next: BoardCursor | null;
};

async function selectPage(
  client: PoolClient,
  column: "place_id" | "workspace_id",
  id: string,
  { limit, after, fields }: BoardListInput,
): Promise<BoardPage> {
  // One extra row tells whether another page follows.
  const { rows } = await client.query<{
    id: string;
    key: string;
    json: Partial<ListedBoard>;
  }>(
    `SELECT b.id, b.name_key AS key,
            (SELECT row_to_json(f) FROM (SELECT ${columns(fields)}) f) AS json
       FROM ${TABLES}
      WHERE b.${column} = $1
        AND ($2::text IS NULL OR (b.name_key, b.id) > ($2::text, $3::uuid))
      ORDER BY b.name_key, b.id
      LIMIT $4`,
    [id, after?.name ?? null, after?.id ?? null, limit + 1],
  );
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(({ json }) =>
      json.symbol ? { ...json, symbol: pageSymbol(json.symbol) } : json,
    ),
    next: last && rows.length > limit ? { name: last.key, id: last.id } : null,
  };
}

/** The boards of a place by name. Null when the actor does not see the place. */
export function listBoards(
  actor: Actor,
  place: BoardPlace,
  input: BoardListInput,
): Promise<BoardPage | null> {
  return withActingAccount(actor, async (client) =>
    (await clientHasPlacePermission(
      client,
      place.kind,
      place.id,
      "project.view",
    ))
      ? selectPage(client, "place_id", place.id, input)
      : null,
  );
}

/** Those of all places of a workspace that the actor sees. Null when it is no member. */
export function listWorkspaceBoards(
  actor: Actor,
  workspaceId: string,
  input: BoardListInput,
): Promise<BoardPage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ member: boolean }>(
      "SELECT app.is_workspace_member($1) AS member",
      [workspaceId],
    );
    return rows[0]!.member
      ? selectPage(client, "workspace_id", workspaceId, input)
      : null;
  });
}
