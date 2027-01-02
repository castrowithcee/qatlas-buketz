import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { fieldParamsSchema } from "@/lib/api/endpoints/felder";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewFieldDeletion } from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, fieldId } = parseInput(
    fieldParamsSchema,
    params,
    "parameter",
  );
  const result = await previewFieldDeletion(auth.actor, workspaceId, fieldId);
  if (result.status !== "ok") return throwFieldRefusal(result.status);
  // What is undefined is left out of the JSON.
  return Response.json({ ...result, status: undefined });
});
