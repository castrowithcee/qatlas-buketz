import {
  TASK_VIEW_CORE_FIELDS,
  taskViewCreationSchema,
  taskViewListQuerySchema,
} from "@/lib/api/endpoints/ansichten";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  positionCursorSchema,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { createTaskView, listTaskViews } from "@/lib/views/workspace";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      taskViewListQuerySchema,
      new URL(request.url),
    );
    const page = await listTaskViews(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, positionCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, TASK_VIEW_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((view) => project(view, selected)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(taskViewCreationSchema, request);
    const result = await createTaskView(auth.actor, workspaceId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.view, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "invalid_name":
        throw errors.invalidRequest("The name is empty or too long.", "name");
      case "invalid_options":
        throw errors.invalidRequest(result.message, "options");
    }
  },
);
