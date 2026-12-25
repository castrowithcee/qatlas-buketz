import { appQueryRefusal } from "@/app/api/v1/apps/entries";
import {
  appBlockParamsSchema,
  appViewSummaryQuerySchema,
} from "@/lib/api/endpoints/app-entries";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { formattedResponse, parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { readAppChart } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const place = parseInput(appBlockParamsSchema, params, "parameter");
    const { filter, q } = parseQuery(
      appViewSummaryQuerySchema,
      new URL(request.url),
    );
    const found = await readAppChart(auth.actor, place, { filter, q });
    if (found.status === "not_found") throw errors.notFound();
    if (found.status === "invalid") throw appQueryRefusal(found);
    const { count, amount, groups, secondGroups } = found;
    return formattedResponse(request, { count, amount, groups, secondGroups });
  },
);
