import { baseTableParamsSchema } from "@/lib/api/endpoints/bases";
import { baseRestorationSchema } from "@/lib/api/endpoints/base-trash";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import { restoreBaseTable } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseTableParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(baseRestorationSchema, request);
    const result = await restoreBaseTable(
      auth.actor,
      baseId,
      tableId,
      requestedVersion(request, version),
    );
    if (result.status !== "restored")
      return throwBaseTrashRefusal(result, "manage");
    const { table, unavailable, hiddenUnavailable, lostLinks } = result;
    const { id, name, version: now } = table;
    return Response.json({
      id,
      name,
      version: now,
      unavailable,
      hiddenUnavailable,
      lostLinks,
    });
  },
);
