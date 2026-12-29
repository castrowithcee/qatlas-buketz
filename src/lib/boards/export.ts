import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectEntries,
  type EntryInput,
  type EntryPage,
} from "@/lib/db/entries";
import {
  exportedHiddenLinksSql,
  exportedLinksSql,
  type Link,
} from "@/lib/links/read";
import { log } from "@/lib/log";
import {
  inScopeSql,
  PRIVATE_PLACES,
  type ExportScope,
} from "@/lib/places/private";
import { instant, personSql, utcDate } from "@/lib/tasks/sql";
import { openBoard, openBoardVersion, type OpenBoard } from "./content-read";
import {
  appStateOf,
  BoardStateError,
  fileOf,
  writeExcalidraw,
  type BoardElement,
} from "./format";
import { SEES_HISTORY, seesPastSql } from "./read";
import { VERSION_COLUMNS, type BoardVersion } from "./versions";

/**
 * The boards of a workspace for its export. Contents are read apart from the boards, one at a time.
 * Row level security decides what there is to read.
 */

type Person = { id: string; name: string };

export type ExportedBoard = {
  id: string;
  /** Of the two only the one of the kind of place the board lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  /** Only in an export of the own personal area, null for a board of a project there. */
  personalId?: string | null;
  name: string;
  links: Omit<Link, "title" | "shortId">[];
  /** Number of further ones. */
  hiddenLinks: number;
  createdOn: string;
  /** Of the last change of the board itself, not of its content. */
  updatedOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: Person | null;
  createdByAgent: boolean | null;
  updatedBy: Person | null;
  updatedByAgent: boolean | null;
  /** Whether versions are missing that belong to the history of another place. Null like the versions. */
  hiddenVersions: boolean | null;
};

/**
 * The boards that the actor sees in projects and teamspaces of a workspace, by id. Personal areas and
 * projects in them are no part of an export. seesHistory: whether it may read the versions of the board.
 * An unknown workspace has none. own: the boards of the own personal area instead.
 */
export function listBoardsForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
  scope: ExportScope = "team",
): Promise<{
  items: { board: ExportedBoard; seesHistory: boolean }[];
  next: string | null;
}> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<
      ExportedBoard & { seesHistory: boolean }
    >(
      `SELECT b.id, CASE WHEN pl.kind = 'project' THEN b.place_id END AS "projectId",
              CASE WHEN pl.kind = 'teamspace' THEN b.place_id END AS "teamspaceId",
              ${scope === "own" ? `CASE WHEN pl.kind = 'personal' THEN b.place_id END AS "personalId",` : ""}
              b.name,
              (SELECT COALESCE(json_agg(json_build_object(
                        'direction', e.direction, 'origin', e.origin, 'kind', e.kind, 'id', e.id)
                        ORDER BY e.direction, e.origin, e.kind, e.id), '[]'::json)
                 FROM (${exportedLinksSql("'board'", "b.id", scope)}) e) AS links,
              ${exportedHiddenLinksSql("'board'", "b.id", scope)} AS "hiddenLinks",
              ${utcDate("b.created_at")} AS "createdOn", ${utcDate("b.updated_at")} AS "updatedOn",
              CASE WHEN x.creation THEN ${instant("b.created_at")} END AS "createdAt",
              CASE WHEN x.change THEN ${instant("b.updated_at")} END AS "updatedAt",
              CASE WHEN x.creation THEN ${personSql("b.created_by")} END AS "createdBy",
              CASE WHEN x.creation THEN b.created_by_token IS NOT NULL END AS "createdByAgent",
              CASE WHEN x.change THEN ${personSql("b.updated_by")} END AS "updatedBy",
              CASE WHEN x.change THEN b.updated_by_token IS NOT NULL END AS "updatedByAgent",
              CASE WHEN x.history THEN app.hides_board_past(b.id) END AS "hiddenVersions",
              x.history AS "seesHistory"
         FROM board b JOIN place pl ON pl.id = b.place_id
        CROSS JOIN LATERAL (
          SELECT ${SEES_HISTORY} AS history, ${seesPastSql("b.created_at")} AS creation,
                 ${seesPastSql("b.updated_at")} AS change OFFSET 0) x
        WHERE b.workspace_id = $1 AND b.deleted_at IS NULL
          AND ${inScopeSql(scope, "b.place_id")}
          AND ($2::uuid IS NULL OR b.id > $2::uuid)
        ORDER BY b.id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const items = rows
      .slice(0, input.limit)
      .map(({ seesHistory, ...board }) => ({ board, seesHistory }));
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.board.id : null,
    };
  });
}

/**
 * The versions of these boards without their contents, oldest first. Those whose history the actor
 * may not read must not be among them.
 */
export function listBoardVersionsForExport(
  actor: Actor,
  boardIds: string[],
  input: EntryInput,
): Promise<EntryPage<BoardVersion>> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<BoardVersion>(
      client,
      boardIds,
      input,
      {
        columns: VERSION_COLUMNS,
        from: "board_version v",
        ownerId: "v.board_id",
        key: [["v.number", "integer"]],
      },
    );
    const items = rows.map((row) => {
      const { owner, number, boardName, reason, name } = row;
      const { revision, actors, createdAt } = row;
      return {
        owner,
        entry: { number, boardName, reason, name, revision, actors, createdAt },
      };
    });
    return { items, next };
  });
}

/** What an export shows of the content of a board or a version. */
export type ExportedBoardContent = {
  /** The text of an `.excalidraw` file without the bytes of images, null when it cannot be read. */
  content: string | null;
  contentUnreadable: boolean;
};

/** The current content, null when the actor does not see the board. */
export const readBoardForExport = (
  actor: Actor,
  boardId: string,
  scope: ExportScope = "team",
) =>
  contentOf(actor, { board: boardId }, scope, () => openBoard(actor, boardId));

/** The content of one of its versions, null when the actor does not see it. */
export const readBoardVersionForExport = (
  actor: Actor,
  boardId: string,
  number: number,
  scope: ExportScope = "team",
) =>
  contentOf(actor, { board: boardId, version: number }, scope, async () => {
    const version = await openBoardVersion(actor, boardId, number);
    return version.status === "ok" ? version : null;
  });

/**
 * Content that is broken must not keep everybody from exporting the rest, and never looks like an
 * empty board.
 */
async function contentOf(
  actor: Actor,
  /** Also for the log. */
  where: { board: string; version?: number },
  scope: ExportScope,
  open: () => Promise<OpenBoard | null>,
): Promise<ExportedBoardContent | null> {
  let opened: OpenBoard | null;
  try {
    opened = await open();
  } catch (error) {
    if (!(error instanceof BoardStateError)) throw error;
    log("error", "content left out of an export", {
      ...where,
      code: error.reason,
    });
    return { content: null, contentUnreadable: true };
  }
  if (!opened) return null;
  const visible = await visibleFiles(actor, where.board, opened, scope);
  const { json } = writeExcalidraw(
    opened.elements,
    appStateOf(opened.look),
    (id) => visible.has(id.toLowerCase()),
  );
  return { content: json, contentUnreadable: false };
}

/** Those of the files on the board that an export may name. */
async function visibleFiles(
  actor: Actor,
  boardId: string,
  { elements }: { elements: readonly BoardElement[] },
  scope: ExportScope,
): Promise<Set<string>> {
  const named = new Set(elements.map(fileOf).filter((id) => id !== undefined));
  if (named.size === 0) return new Set();
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT f.id FROM file f
        WHERE f.id = ANY ($1::uuid[])
          ${scope === "own" ? "" : `AND (f.place_id NOT IN (${PRIVATE_PLACES}) OR f.place_id = (SELECT b.place_id FROM board b WHERE b.id = $2))`}`,
      scope === "own" ? [[...named]] : [[...named], boardId],
    );
    return new Set(rows.map(({ id }) => id));
  });
}
