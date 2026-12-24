import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { baseRestorationSchema } from "@/lib/api/endpoints/base-trash";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import { restoreBaseEntry } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, entryId } = parseInput(
      baseEntryParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(baseRestorationSchema, request);
    const result = await restoreBaseEntry(
      auth.actor,
      baseId,
      tableId,
      entryId,
      requestedVersion(request, version),
    );
    if (result.status !== "restored")
      return throwBaseTrashRefusal(result, "edit");
    // What is undefined is left out of the JSON.
    return Response.json({ ...result, status: undefined });
  },
);
