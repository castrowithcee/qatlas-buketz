import {
  BOARD_FIELDS,
  boardChangeSchema,
  boardParamsSchema,
  boardQuerySchema,
} from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import {
  changeBoard,
  deleteBoard,
  getBoard,
  type BoardField,
} from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const { fields } = parseQuery(boardQuerySchema, new URL(request.url));
    const board = await getBoard(
      auth.actor,
      boardId,
      selectFields(fields, BOARD_FIELDS) as BoardField[],
    );
    if (!board) throw errors.notFound();
    return Response.json(board);
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const { version, ...changes } = await parseBody(boardChangeSchema, request);
    const result = await changeBoard(auth.actor, boardId, {
      version: requestedVersion(request, version),
      ...changes,
    });
    return result.status === "changed"
      ? Response.json(result.board)
      : throwBoardRefusal(result);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const version = requestedVersion(request);
    const result = await deleteBoard(auth.actor, boardId, version);
    return result.status === "deleted"
      ? Response.json(result.board)
      : throwBoardRefusal(result);
  },
);
