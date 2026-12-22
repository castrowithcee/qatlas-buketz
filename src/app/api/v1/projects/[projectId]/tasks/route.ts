import {
  TASK_CORE_FIELDS,
  taskCreationSchema,
  taskCursorSchema,
  taskListQuerySchema,
  taskOrder,
} from "@/lib/api/endpoints/aufgaben";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { createTask, listTasksPage, type ListField } from "@/lib/tasks";
import { refuseIncomplete } from "../../../tasks/incomplete-refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { limit, cursor, fields, sort, order, ...filters } = parseQuery(
      taskListQuerySchema,
      new URL(request.url),
    );
    const page = await listTasksPage(auth.actor, projectId, {
      filter: filters,
      sort: taskOrder(sort),
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, taskCursorSchema(sort, order))
        : null,
      fields: selectFields(fields, TASK_CORE_FIELDS) as ListField[],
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

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const body = await parseBody(taskCreationSchema, request);
    const result = await createTask(auth.actor, projectId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.task, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "incomplete":
        return refuseIncomplete(result);
    }
  },
);
