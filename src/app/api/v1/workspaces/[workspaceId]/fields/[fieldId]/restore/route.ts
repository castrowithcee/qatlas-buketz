import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import {
  fieldParamsSchema,
  fieldRestorationSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreField } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(fieldRestorationSchema, request);
    const result = await restoreField(auth.actor, workspaceId, fieldId, {
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "restored":
        return Response.json(result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
