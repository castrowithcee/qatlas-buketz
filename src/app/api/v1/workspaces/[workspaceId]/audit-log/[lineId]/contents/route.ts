import { throwAuditRefusal } from "@/app/api/v1/workspaces/[workspaceId]/audit-log/refusal";
import {
  AUDIT_CONTENT_FIELDS,
  auditContentCursorSchema,
  auditContentListQuerySchema,
  auditLineParamsSchema,
} from "@/lib/api/endpoints/protokoll";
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
import { listAuditContents } from "@/lib/audit";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, lineId } = parseInput(
      auditLineParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(auditContentListQuerySchema, new URL(request.url));
    const page = await listAuditContents(auth.actor, workspaceId, lineId, {
      search: query.search,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, auditContentCursorSchema)
        : null,
    });
    if (page.status !== "ok") return throwAuditRefusal(page.status);
    const fields = selectFields(query.fields, AUDIT_CONTENT_FIELDS);
    return listResponse(
      request,
      page.items.map((content) => project(content, fields)),
      page.next && encodeCursor(page.next),
    );
  },
);
