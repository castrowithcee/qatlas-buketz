import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwDeletionRefusal } from "@/app/api/v1/pages/refusal";
import { previewPageDeletion } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const result = await previewPageDeletion(auth.actor, pageId);
  if (result.status !== "ok") return throwDeletionRefusal(result);
  return Response.json({
    subpages: result.subpages,
    restorableUntil: result.restorableUntil,
  });
});
