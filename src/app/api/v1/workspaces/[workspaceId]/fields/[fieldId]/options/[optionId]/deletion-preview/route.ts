import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { optionParamsSchema } from "@/lib/api/endpoints/felder";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewOptionDeletion } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, fieldId, optionId } = parseInput(
    optionParamsSchema,
    params,
    "parameter",
  );
  const result = await previewOptionDeletion(
    auth.actor,
    workspaceId,
    fieldId,
    optionId,
  );
  if (result.status !== "ok") return throwFieldRefusal(result.status);
  // What is undefined is left out of the JSON.
  return Response.json({ ...result, status: undefined });
});
