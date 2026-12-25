import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import {
  BASE_ENTRY_CHANGE_FIELDS,
  baseEntryHistoryQuerySchema,
  baseHistoryCursorSchema,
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
import { listBaseEntryHistory } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const ref = parseInput(baseEntryParamsSchema, params, "parameter");
    const query = parseQuery(baseEntryHistoryQuerySchema, new URL(request.url));
    const page = await listBaseEntryHistory(auth.actor, ref, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseHistoryCursorSchema).after
        : null,
    });
    if (page.status !== "ok") return throwBaseHistoryRefusal(page);
    const fields = selectFields(query.fields, BASE_ENTRY_CHANGE_FIELDS);
    return listResponse(
      request,
      page.items.map((change) => project(change, fields)),
      page.next && encodeCursor({ after: page.next }),
    );
  },
);
