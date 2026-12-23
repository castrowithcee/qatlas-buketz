import { linkPreviewRequestSchema } from "@/lib/api/endpoints/projektwissen";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { requestLinkPreview } from "@/lib/link-previews";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { url, reload } = await parseBody(linkPreviewRequestSchema, request);
    const result = await requestLinkPreview(auth.actor, workspaceId, url, {
      reload,
    });
    if (result.status === "not_found") throw errors.notFound();
    if (result.status === "disabled") throw errors.linkPreviewsDisabled();
    if (result.status === "limited") {
      throw errors.rateLimited(result.retryAfter);
    }
    if (result.status === "invalid") {
      throw errors.invalidRequest("This address is never fetched.", "url");
    }
    return Response.json(result.preview);
  },
);
