import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import {
  projectFieldParamsSchema,
  removalSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { removeProjectField } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, projectFieldId } = parseInput(
      projectFieldParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(removalSchema, request);
    const result = await removeProjectField(
      auth.actor,
      projectId,
      projectFieldId,
      { version: requestedVersion(request, version) },
    );
    switch (result.status) {
      case "removed": {
        const { field, restore } = result;
        return Response.json({ archived: false, field, restore });
      }
      case "archived":
        return Response.json({
          archived: true,
          field: result.field,
          restore: null,
        });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "not_for_tasks":
        throw errors.conflict(
          "Only a field of the tasks can be taken from them.",
          undefined,
          "Name a binding with target task.",
        );
      case "field_archived":
        throw errors.conflict(
          "The field is archived.",
          undefined,
          "Bring the field back first: PATCH it with archived false.",
        );
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
