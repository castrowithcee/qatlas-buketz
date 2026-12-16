import {
  HISTORY_CORE_FIELDS,
  entryCursorSchema,
  historyListQuerySchema,
  taskParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listHistory } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { limit, cursor, fields, order } = parseQuery(
      historyListQuerySchema,
      new URL(request.url),
    );
    const page = await listHistory(auth.actor, taskId, {
      descending: order === "desc",
      limit,
      after: cursor ? decodeCursor(cursor, entryCursorSchema(order)).id : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "The account may not see the history of this task.",
        );
      case "invalid_cursor":
        throw errors.invalidRequest(
          "The cursor is not valid.",
          "cursor",
          "Request the start again without 'cursor'.",
        );
    }
    const selected = selectFields(fields, HISTORY_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, selected)),
      page.next ? encodeCursor({ order, id: page.next }) : null,
    );
  },
);
