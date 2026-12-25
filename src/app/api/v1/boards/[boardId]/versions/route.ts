import { versionCursorSchema } from "@/lib/api/endpoints/aufgaben";
import {
  BOARD_VERSION_CORE_FIELDS,
  boardVersionCreationSchema,
  boardVersionListQuerySchema,
} from "@/lib/api/endpoints/board-inhalt";
import { boardParamsSchema } from "@/lib/api/endpoints/boards";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  opening,
  throwContentRefusal,
} from "@/app/api/v1/boards/content-answer";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import {
  listBoardVersions,
  prepareNamedBoardVersion,
  saveNamedBoardVersion,
} from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const { limit, cursor, fields, order } = parseQuery(
      boardVersionListQuerySchema,
      new URL(request.url),
    );
    const result = await listBoardVersions(auth.actor, boardId, {
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, versionCursorSchema(order)).number
        : null,
    });
    if (result.status !== "ok") return throwContentRefusal(result);
    const selected = selectFields(fields, BOARD_VERSION_CORE_FIELDS);
    return listResponse(
      request,
      result.items.map((version) => project(version, selected)),
      result.next ? encodeCursor({ order, number: result.next }) : null,
      { hiddenVersions: result.hidden },
    );
  },
);

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { boardId } = parseInput(boardParamsSchema, params, "parameter");
      const { name } = await parseBody(boardVersionCreationSchema, request);
      const result = await opening(
        prepareNamedBoardVersion(auth.actor, boardId, name),
      );
      if (result.status === "prepared") {
        return { boardId, version: result.version };
      }
      return result.status === "invalid"
        ? throwBoardRefusal(result)
        : throwContentRefusal(result);
    },
  },
  async ({ auth }, { boardId, version }) => {
    const result = await saveNamedBoardVersion(auth.actor, boardId, version);
    if (result.status !== "saved") return throwContentRefusal(result);
    return Response.json(result.version, { status: 201 });
  },
);
