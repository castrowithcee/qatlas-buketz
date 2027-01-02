import { throwPromotionRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { fieldParamsSchema, promotionSchema } from "@/lib/api/endpoints/felder";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewPromotion, promoteField } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, fieldId } = parseInput(
    fieldParamsSchema,
    params,
    "parameter",
  );
  const result = await previewPromotion(auth.actor, workspaceId, fieldId);
  if (result.status !== "ok") return throwPromotionRefusal(result.status);
  const { field, existing } = result;
  return Response.json({ field, existingField: existing });
});

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, fieldId } = parseInput(
      fieldParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(promotionSchema, request);
    const result = await promoteField(auth.actor, workspaceId, fieldId, {
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "promoted":
        return Response.json(result.field);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "exists": {
        const { id, name, version: current } = result.field;
        throw errors.conflict(
          `The workspace has a field named '${name}' already: id ${id}, version ${current}.`,
          "name",
          "Use that field in the project, or rename one of the two first.",
        );
      }
      default:
        return throwPromotionRefusal(result.status);
    }
  },
);
