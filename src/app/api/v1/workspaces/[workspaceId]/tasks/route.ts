import {
  WORKSPACE_TASK_CORE_FIELDS,
  taskCursorSchema,
  taskOrder,
  workspaceTaskListQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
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
import { listWorkspaceTasksPage, type TaskField } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields, sort, order, ...filter } = parseQuery(
      workspaceTaskListQuerySchema,
      new URL(request.url),
    );
    const page = await listWorkspaceTasksPage(auth.actor, workspaceId, {
      filter,
      sort: taskOrder(sort),
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, taskCursorSchema(sort, order))
        : null,
      fields: selectFields(fields, WORKSPACE_TASK_CORE_FIELDS) as TaskField[],
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "invalid":
        throw errors.invalidRequest(page.message, page.field);
      case "invalid_cursor":
        throw errors.invalidRequest(
          "The cursor is not valid.",
          "cursor",
          "Request the start again without 'cursor'.",
        );
    }
    return listResponse(
      request,
      page.items,
      page.next ? encodeCursor({ sort, order, ...page.next }) : null,
    );
  },
);
