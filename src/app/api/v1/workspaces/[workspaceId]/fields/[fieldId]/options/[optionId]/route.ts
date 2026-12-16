import {
  optionChangeSchema,
  optionParamsSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeOption } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId, optionId } = parseInput(
      optionParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(optionChangeSchema, request);
    const result = await changeOption(
      auth.actor,
      workspaceId,
      fieldId,
      optionId,
      {
        ...change,
        version: requestedVersion(request, version),
      },
    );
    if (result.status === "changed") return Response.json(result.option);
    if (result.status === "version_conflict") {
      throw errors.versionConflict(result.currentVersion);
    }
    return throwFieldRefusal(result.status);
  },
);
