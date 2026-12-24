import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  exportedHiddenLinksSql,
  exportedLinksSql,
  type Link,
} from "@/lib/links/read";
import { log } from "@/lib/log";
import { inScopeSql, type ExportScope } from "@/lib/places/private";
import { instant, personSql, utcDate } from "@/lib/tasks/sql";
import { openBoard, writeBoardFile } from "./content-read";
import { BoardStateError } from "./format";

/**
 * The boards of a workspace for its export, the content of each one apart from them. Row level
 * security decides what there is to read.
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
  links: Omit<Link, "title">[];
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
};

/**
 * The boards that the actor sees in projects and teamspaces of a workspace, by id. Personal areas and
 * projects in them are no part of an export. An unknown workspace has none. own: the boards of the own
 * personal area instead.
 */
export function listBoardsForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
  scope: ExportScope = "team",
): Promise<{ items: ExportedBoard[]; next: string | null }> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<ExportedBoard>(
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
              CASE WHEN x.history THEN ${instant("b.created_at")} END AS "createdAt",
              CASE WHEN x.history THEN ${instant("b.updated_at")} END AS "updatedAt",
              CASE WHEN x.history THEN ${personSql("b.created_by")} END AS "createdBy",
              CASE WHEN x.history THEN b.created_by_token IS NOT NULL END AS "createdByAgent",
              CASE WHEN x.history THEN ${personSql("b.updated_by")} END AS "updatedBy",
              CASE WHEN x.history THEN b.updated_by_token IS NOT NULL END AS "updatedByAgent"
         FROM board b JOIN place pl ON pl.id = b.place_id
        CROSS JOIN LATERAL (
          SELECT b.place_id IN (SELECT app.places_with_permission('project.history')) AS history) x
        WHERE b.workspace_id = $1 AND b.deleted_at IS NULL
          AND ${inScopeSql(scope, "b.place_id")}
          AND ($2::uuid IS NULL OR b.id > $2::uuid)
        ORDER BY b.id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

/** What an export shows of the content of a board. */
export type ExportedBoardContent = {
  /** The text of an `.excalidraw` file without the bytes of images, null when it cannot be read. */
  content: string | null;
  contentUnreadable: boolean;
};

/**
 * The current content, null when the actor does not see the board. One that is broken must not keep
 * everybody from exporting the rest, and never looks like an empty one.
 */
export async function readBoardForExport(
  actor: Actor,
  boardId: string,
): Promise<ExportedBoardContent | null> {
  try {
    const board = await openBoard(actor, boardId);
    return (
      board && { content: writeBoardFile(board), contentUnreadable: false }
    );
  } catch (error) {
    if (!(error instanceof BoardStateError)) throw error;
    log("error", "content left out of an export", {
      board: boardId,
      code: error.reason,
    });
    return { content: null, contentUnreadable: true };
  }
}
