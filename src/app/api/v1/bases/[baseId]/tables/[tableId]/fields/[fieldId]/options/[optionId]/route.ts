import {
  baseFieldOptionChangeSchema,
  baseFieldOptionParamsSchema,
} from "@/lib/api/endpoints/base-fields";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseFieldRefusal } from "@/app/api/v1/bases/answer";
import { changeBaseFieldOption } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId, optionId } = parseInput(
      baseFieldOptionParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseFieldOptionChangeSchema,
      request,
    );
    const result = await changeBaseFieldOption(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      optionId,
      { ...change, version: requestedVersion(request, version) },
    );
    if (result.status !== "changed") return throwBaseFieldRefusal(result);
    return Response.json(result.option);
  },
);
