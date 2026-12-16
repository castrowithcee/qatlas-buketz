import {
  projectFieldChangeSchema,
  projectFieldParamsSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeProjectField } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, projectFieldId } = parseInput(
      projectFieldParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      projectFieldChangeSchema,
      request,
    );
    const result = await changeProjectField(
      auth.actor,
      projectId,
      projectFieldId,
      {
        ...change,
        version: requestedVersion(request, version),
      },
    );
    switch (result.status) {
      case "changed":
        return Response.json(result.projectField);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "invalid_default":
        throw errors.invalidRequest(result.message, "defaultValue");
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
