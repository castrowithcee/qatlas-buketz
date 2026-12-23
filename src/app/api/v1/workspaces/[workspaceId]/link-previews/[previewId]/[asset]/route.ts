import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { linkPreviewAssetParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { deliveryHeaders } from "@/lib/files";
import { openLinkPreviewAsset } from "@/lib/link-previews";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId, previewId, asset } = parseInput(
      linkPreviewAssetParamsSchema,
      params,
      "parameter",
    );
    const found = await openLinkPreviewAsset(
      auth.actor,
      workspaceId,
      previewId,
      asset,
    );
    if (!found) throw errors.notFound();
    // As for files: nobody would close the content of a HEAD request.
    const body =
      request.method === "HEAD"
        ? null
        : (NodeReadableStream.from(await found.open()) as ReadableStream);
    return new Response(body, {
      headers: deliveryHeaders(
        { name: asset, contentType: found.contentType },
        true,
      ),
    });
  },
);
