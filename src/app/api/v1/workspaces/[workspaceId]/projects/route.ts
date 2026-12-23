import {
  PROJECT_CORE_FIELDS,
  projectCursorSchema,
  projectListQuerySchema,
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
    const query = parseQuery(projectListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, PROJECT_CORE_FIELDS);
    const page = await listProjectsPage(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, projectCursorSchema)
        : null,
      responsibleGroupId: query.responsibleGroupId,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map(({ roleName, ...rest }) =>
        project({ ...rest, role: roleName }, fields),
      ),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);
