import { appEntryChange } from "@/app/api/v1/apps/entries";
import { appEntryParamsSchema } from "@/lib/api/endpoints/app-entries";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getAppEntry } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { entryId, ...place } = parseInput(
    appEntryParamsSchema,
    params,
    "parameter",
  );
  const entry = await getAppEntry(auth.actor, place, entryId);
  if (!entry) throw errors.notFound();
  return Response.json(entry);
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
