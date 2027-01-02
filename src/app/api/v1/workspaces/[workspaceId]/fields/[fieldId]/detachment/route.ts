import { throwDetachmentRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import {
  detachmentSchema,
  fieldParamsSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { detachField } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const { projectId, version } = await parseBody(detachmentSchema, request);
    const result = await detachField(auth.actor, workspaceId, fieldId, {
      projectId,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "detached": {
        const { field, projectField } = result;
        return Response.json({ field, projectField });
      }
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwDetachmentRefusal(result.status);
    }
  },
);
