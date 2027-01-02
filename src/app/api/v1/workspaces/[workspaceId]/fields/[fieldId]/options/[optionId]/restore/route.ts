import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import {
  fieldRestorationSchema,
  optionParamsSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreOption } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId, optionId } = parseInput(
      optionParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(fieldRestorationSchema, request);
    const result = await restoreOption(
      auth.actor,
      workspaceId,
      fieldId,
      optionId,
      { version: requestedVersion(request, version) },
    );
    switch (result.status) {
      case "restored":
        return Response.json(result.option);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
