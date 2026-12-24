import {
  pageParamsSchema,
  pagePlacePreviewQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { filesPreviewAnswer } from "@/app/api/v1/pages/files-answer";
import { targetPlace } from "@/app/api/v1/pages/place";
import { throwPlaceMoveRefusal } from "@/app/api/v1/pages/refusal";
import { previewPageRestoration } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const target = parseQuery(
      pagePlacePreviewQuerySchema,
      new URL(request.url),
    );
    const result = await converting(
      previewPageRestoration(auth.actor, pageId, targetPlace(target)),
    );
    if (result.status !== "ok") return throwPlaceMoveRefusal(result);
    return Response.json({
      pages: result.pages,
      newReaders: result.newReaders.map(({ roleName, ...reader }) => ({
        ...reader,
        role: roleName,
      })),
      files: filesPreviewAnswer(result.files),
    });
  },
);
