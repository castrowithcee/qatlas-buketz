import {
  baseEntrySummaryQuery,
  baseEntrySummaryQuerySchema,
} from "@/lib/api/endpoints/base-entry-query";
import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { formattedResponse, parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { readBaseChart, summarizeBaseEntries } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(baseEntrySummaryQuerySchema, new URL(request.url));
    const at = [auth.actor, baseId, tableId] as const;
    const { status, ...result } = query.chart
      ? await readBaseChart(...at, {
          ...query.chart,
          filter: query.filter,
          withoutAccount: query.withoutAccount === "true",
        })
      : await summarizeBaseEntries(...at, baseEntrySummaryQuery(query));
    if (status === "not_found") throw errors.notFound();
    if (status === "too_slow") throw errors.calculationTooLong();
    if ("message" in result) {
      throw errors.invalidRequest(result.message, result.field);
    }
    if ("secondGroups" in result) {
      const { pendingEntries, ...chart } = result;
      const { count } = chart;
      const none = { summary: {}, groups: [], moreGroups: false };
      return formattedResponse(request, {
        ...{ count, ...none, chart },
        ...(pendingEntries && { pendingEntries }),
      });
    }
    return formattedResponse(request, result);
  },
);
