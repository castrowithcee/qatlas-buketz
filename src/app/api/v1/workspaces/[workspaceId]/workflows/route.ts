import { shown } from "@/app/api/v1/workflows/answer";
import {
  WORKFLOW_CORE_FIELDS,
  workflowCursorSchema,
  workflowListQuerySchema,
} from "@/lib/api/endpoints/workflows";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { listWorkspaceWorkflows } from "@/lib/workflows/lists";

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
      workflowListQuerySchema,
      new URL(request.url),
    );
    const page = await listWorkspaceWorkflows(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, workflowCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, WORKFLOW_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(shown(item), selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
