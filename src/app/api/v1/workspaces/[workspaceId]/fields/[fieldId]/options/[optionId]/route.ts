import {
  optionChangeSchema,
  optionDeletionQuerySchema,
  optionParamsSchema,
} from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { changeOption, deleteOption } from "@/lib/fields";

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

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId, optionId } = parseInput(
      optionParamsSchema,
      params,
      "parameter",
    );
    const { replaceWith } = parseQuery(
      optionDeletionQuerySchema,
      new URL(request.url),
    );
    const result = await deleteOption(
      auth.actor,
      workspaceId,
      fieldId,
      optionId,
      { version: requestedVersion(request), replaceWith },
    );
    switch (result.status) {
      case "deleted":
      case "deactivated":
        return Response.json({
          deleted: result.status === "deleted",
          version: result.option.version,
          restorableUntil:
            result.status === "deleted" ? result.option.restorableUntil : null,
        });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "invalid_replacement":
        throw errors.invalidRequest(
          "'replaceWith' must name another active option of this field.",
          "replaceWith",
        );
      default:
        return throwFieldRefusal(result.status);
    }
  },
);
