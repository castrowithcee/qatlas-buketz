import { appEntryList } from "@/app/api/v1/apps/entries";
import { appPageParamsSchema } from "@/lib/api/endpoints/app-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) =>
  appEntryList(request, auth.actor, {
    ...parseInput(appPageParamsSchema, params, "parameter"),
    blockId: null,
  }),
);
