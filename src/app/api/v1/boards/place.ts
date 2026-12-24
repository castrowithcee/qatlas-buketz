import {
  BOARD_CORE_FIELDS,
  BOARD_TRASH_FIELDS,
  boardCreationSchema,
  boardCursorSchema,
  boardListQuerySchema,
  boardTrashCursorSchema,
  boardTrashListQuerySchema,
} from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import {
  createBoard,
  listBoards,
  listTrashedBoards,
  type BoardField,
  type BoardPlace,
} from "@/lib/boards";
import { throwBoardRefusal } from "./refusal";

/** What the boards of a project, a teamspace and a personal area have in common. */

export async function listPlaceBoards(
  { request, auth }: ApiContext,
  place: BoardPlace,
): Promise<Response> {
  const query = parseQuery(boardListQuerySchema, new URL(request.url));
  const page = await listBoards(auth.actor, place, {
    limit: query.limit,
    after: query.cursor ? decodeCursor(query.cursor, boardCursorSchema) : null,
    fields: selectFields(query.fields, BOARD_CORE_FIELDS) as BoardField[],
  });
  if (!page) throw errors.notFound();
  return listResponse(
    request,
    page.items,
    page.next && encodeCursor(page.next),
  );
}

export async function createPlaceBoard(
  { request, auth }: ApiContext,
  place: BoardPlace,
): Promise<Response> {
  const input = await parseBody(boardCreationSchema, request);
  const result = await createBoard(auth.actor, place, input);
  if (result.status !== "created") return throwBoardRefusal(result);
  return Response.json(result.board, { status: 201 });
}

export async function listPlaceBoardTrash(
  { request, auth }: ApiContext,
  place: BoardPlace,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    boardTrashListQuerySchema,
    new URL(request.url),
  );
  const page = await listTrashedBoards(auth.actor, place, {
    limit,
    after: cursor ? decodeCursor(cursor, boardTrashCursorSchema) : null,
  });
  if (page.status !== "ok") return throwBoardRefusal({ status: page.status });
  const selected = selectFields(fields, BOARD_TRASH_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
}
