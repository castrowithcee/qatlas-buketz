import { baseEntryListSchema } from "@/lib/api/endpoints/base-trash";
import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { entryResults, throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import { countEntries } from "@/app/api/v1/bases/entry-count";
import { restoreBaseEntries } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", changes: countEntries },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const { entries } = await parseBody(baseEntryListSchema, request);
    const done = await restoreBaseEntries(auth.actor, baseId, tableId, entries);
    if (done.status !== "written") return throwBaseTrashRefusal(done, "edit");
    return Response.json({ results: entryResults(done.results) });
  },
);
