import {
  COMMENT_CORE_FIELDS,
  commentCreationSchema,
  commentListQuerySchema,
  entryCursorSchema,
  taskParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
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
import { addComment, listComments } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { limit, cursor, fields, order } = parseQuery(
      commentListQuerySchema,
      new URL(request.url),
    );
    const page = await listComments(auth.actor, taskId, {
      descending: order === "desc",
      limit,
      after: cursor ? decodeCursor(cursor, entryCursorSchema(order)).id : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "invalid_cursor":
        throw errors.invalidRequest(
          "The cursor is not valid.",
          "cursor",
          "Request the start again without 'cursor'.",
        );
    }
    const selected = selectFields(fields, COMMENT_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((comment) => project(comment, selected)),
      page.next ? encodeCursor({ order, id: page.next }) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { body } = await parseBody(commentCreationSchema, request);
    const result = await addComment(auth.actor, taskId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.comment, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not comment on this task.");
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
    }
  },
);
