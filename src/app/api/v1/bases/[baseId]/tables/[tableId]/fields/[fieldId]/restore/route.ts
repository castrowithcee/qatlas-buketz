import { baseFieldParamsSchema } from "@/lib/api/endpoints/base-fields";
import { baseRestorationSchema } from "@/lib/api/endpoints/base-trash";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseTrashRefusal } from "@/app/api/v1/bases/trash";
import { restoreBaseField } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(baseRestorationSchema, request);
    const result = await restoreBaseField(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      requestedVersion(request, version),
    );
    if (result.status !== "restored")
      return throwBaseTrashRefusal(result, "manage");
    const { field, unavailable, hiddenUnavailable, lostLinks } = result;
    const { id, version: now } = field;
    return Response.json({
      id,
      version: now,
      unavailable,
      hiddenUnavailable,
      lostLinks,
    });
  },
);
