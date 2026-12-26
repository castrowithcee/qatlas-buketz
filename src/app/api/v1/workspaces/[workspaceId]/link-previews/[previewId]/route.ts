import { linkPreviewParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getLinkPreview } from "@/lib/link-previews";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { workspaceId, previewId } = parseInput(
    linkPreviewParamsSchema,
    params,
    "parameter",
  );
  const preview = await getLinkPreview(auth.actor, workspaceId, previewId);
  if (!preview) throw errors.notFound();
  return Response.json(preview);
});
