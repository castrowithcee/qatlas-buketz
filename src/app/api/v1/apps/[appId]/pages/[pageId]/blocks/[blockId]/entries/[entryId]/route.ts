import { appEntryChange } from "@/app/api/v1/apps/entries";
import { appBlockEntryParamsSchema } from "@/lib/api/endpoints/app-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any", idempotent: "operations" },
  ({ params, ...called }) => {
    const { entryId, ...place } = parseInput(
      appBlockEntryParamsSchema,
      params,
      "parameter",
    );
    return appEntryChange(called, place, entryId);
  },
);
