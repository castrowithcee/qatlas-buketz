import { appEntryChange, appEntryContent } from "@/app/api/v1/apps/entries";
import { appEntryParamsSchema } from "@/lib/api/endpoints/app-entries";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ auth, params }) => {
  const { entryId, ...place } = parseInput(
    appEntryParamsSchema,
    params,
    "parameter",
  );
  return appEntryContent(auth.actor, place, entryId);
});

export const PATCH = apiRoute(
  { access: "any", idempotent: "operations" },
  ({ params, ...called }) => {
    const { entryId, ...place } = parseInput(
      appEntryParamsSchema,
      params,
      "parameter",
    );
    return appEntryChange(called, { ...place, blockId: null }, entryId);
  },
);
