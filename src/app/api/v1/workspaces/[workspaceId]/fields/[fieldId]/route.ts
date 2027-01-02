import {
  fieldChangeSchema,
  fieldParamsSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeField, deleteField } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(fieldChangeSchema, request);
    const result = await changeField(auth.actor, workspaceId, fieldId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "type_change":
        throw errors.conflict(
          "The type of a field only changes together with its values.",
          "type",
          "Preview the conversion with GET on /conversion below this field, then run it with POST there.",
        );
      default:
        return throwFieldRefusal(result.status);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteField(auth.actor, workspaceId, fieldId, {
      version: requestedVersion(request),
    });
    switch (result.status) {
      case "deleted":
        return Response.json(result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
