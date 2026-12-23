import {
  projectViewCreationSchema,
  projectViewListQuerySchema,
  VIEW_CORE_FIELDS,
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
import { createProjectView, listProjectViewsPage } from "@/lib/views/projects";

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
      projectViewListQuerySchema,
      new URL(request.url),
    );
    const page = await listProjectViewsPage(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, positionCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, VIEW_CORE_FIELDS);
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
    const body = await parseBody(projectViewCreationSchema, request);
    const result = await createProjectView(auth.actor, workspaceId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.view, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "invalid_name":
        throw errors.invalidRequest("The name is empty or too long.", "name");
      case "invalid_options":
        throw errors.invalidRequest(
          `The workspace does not offer: ${result.ignored.map(({ key }) => key).join(", ")}.`,
          "options",
        );
    }
  },
);
