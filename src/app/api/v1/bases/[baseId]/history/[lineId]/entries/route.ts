import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import {
  BASE_CHANGE_FIELDS,
  baseChangeListQuerySchema,
  baseHistoryCursorSchema,
  baseHistoryLineParamsSchema,
} from "@/lib/api/endpoints/base-history";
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
import { listBaseHistoryChanges } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, lineId } = parseInput(
      baseHistoryLineParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(baseChangeListQuerySchema, new URL(request.url));
    const page = await listBaseHistoryChanges(auth.actor, baseId, lineId, {
      operationId: query.operation,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseHistoryCursorSchema).after
        : null,
    });
    if (page.status !== "ok") return throwBaseHistoryRefusal(page);
    const fields = selectFields(query.fields, BASE_CHANGE_FIELDS);
    return listResponse(
      request,
      page.items.map((change) => project(change, fields)),
      page.next && encodeCursor({ after: page.next }),
    );
  },
);
