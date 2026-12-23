import {
  PROJECT_CORE_FIELDS,
  projectCursorSchema,
  projectListQuerySchema,
  projectOrder,
  workspaceParamsSchema,
} from "@/lib/api/endpoints/zugriff";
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
import { listProjectsPage } from "@/lib/projects";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const {
      limit,
      cursor,
      sort,
      order,
      fields: requested,
      responsibleGroupId,
      ...filter
    } = parseQuery(projectListQuerySchema, new URL(request.url));
    const fields = selectFields(requested, PROJECT_CORE_FIELDS);
    const page = await listProjectsPage(auth.actor, workspaceId, {
      filter: { ...filter, responsibleGroup: responsibleGroupId },
      sort: projectOrder(sort),
      descending: order === "desc",
      limit,
      after: cursor
        ? decodeCursor(cursor, projectCursorSchema(sort, order))
        : null,
      members: fields.includes("members"),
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
      page.items.map(({ roleName, ...rest }) =>
        project({ ...rest, role: roleName }, fields),
      ),
      page.next ? encodeCursor({ sort, order, ...page.next }) : null,
    );
  },
);
