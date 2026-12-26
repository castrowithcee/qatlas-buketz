import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import {
  BASE_HISTORY_FIELDS,
  baseHistoryCursorSchema,
  baseHistoryListQuerySchema,
} from "@/lib/api/endpoints/base-history";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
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
import { listBaseHistory } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const query = parseQuery(baseHistoryListQuerySchema, new URL(request.url));
    const page = await listBaseHistory(auth.actor, baseId, {
      tableId: query.table,
      accountId: query.account,
      tokenId: query.token,
      from: query.from,
      to: query.to,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseHistoryCursorSchema).after
        : null,
    });
    if (page.status !== "ok") return throwBaseHistoryRefusal(page);
    const fields = selectFields(query.fields, BASE_HISTORY_FIELDS);
    return listResponse(
      request,
      page.items.map((line) => project(line, fields)),
      page.next && encodeCursor({ after: page.next }),
    );
  },
);
