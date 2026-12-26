import { appViewSummary } from "@/app/api/v1/apps/entries";
import { appBlockParamsSchema } from "@/lib/api/endpoints/app-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) =>
  appViewSummary(
    request,
    auth.actor,
    parseInput(appBlockParamsSchema, params, "parameter"),
  ),
);
