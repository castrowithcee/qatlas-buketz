import {
  ROLE_CORE_FIELDS,
  roleListQuerySchema,
} from "@/lib/api/endpoints/rollen";
import {
  groupCursorSchema,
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
import { toAnswer } from "@/app/api/v1/workspaces/[workspaceId]/roles/answer";
import { listRoles } from "@/lib/roles";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(roleListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, ROLE_CORE_FIELDS);
    const page = await listRoles(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, groupCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((role) => project(toAnswer(role), fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);
