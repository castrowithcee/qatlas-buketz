import {
  WORKSPACE_BOARD_CORE_FIELDS,
  boardCursorSchema,
  workspaceBoardListQuerySchema,
} from "@/lib/api/endpoints/boards";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listWorkspaceBoards, type BoardField } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      workspaceBoardListQuerySchema,
      new URL(request.url),
    );
    const page = await listWorkspaceBoards(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, boardCursorSchema)
        : null,
      fields: selectFields(
        query.fields,
        WORKSPACE_BOARD_CORE_FIELDS,
      ) as BoardField[],
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items,
      page.next && encodeCursor(page.next),
    );
  },
);
