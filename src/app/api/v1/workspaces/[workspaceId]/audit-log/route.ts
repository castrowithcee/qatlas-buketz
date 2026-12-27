import {
  AUDIT_LINE_FIELDS,
  auditLineCursorSchema,
  auditLineListQuerySchema,
} from "@/lib/api/endpoints/protokoll";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { listAuditLines } from "@/lib/audit";
import { throwAuditRefusal } from "./refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(auditLineListQuerySchema, new URL(request.url));
    const page = await listAuditLines(auth.actor, workspaceId, {
      actions: query.action,
      accountIds: query.account,
      tokenIds: query.token,
      placeIds: query.place,
      channels: query.channel,
      from: query.from,
      to: query.to,
      search: query.search,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, auditLineCursorSchema)
        : null,
    });
    if (page.status !== "ok") return throwAuditRefusal(page.status);
    const fields = selectFields(query.fields, AUDIT_LINE_FIELDS);
    return listResponse(
      request,
      page.items.map((line) => project(line, fields)),
      page.next && encodeCursor(page.next),
    );
  },
);
