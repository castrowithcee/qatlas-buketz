import { converting } from "@/app/api/v1/pages/content-answer";
import { throwPagesMoveRefusal } from "@/app/api/v1/pages/move/request";
import { namedPlace, placePreviewAnswer } from "@/app/api/v1/pages/place";
import { pagesMovePreviewSchema } from "@/lib/api/endpoints/uebergabe";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewPagesMove } from "@/lib/pages";

export const dynamic = "force-dynamic";

// A POST only because of the list of ids.
export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth }) => {
    const body = await parseBody(pagesMovePreviewSchema, request);
    const result = await converting(
      previewPagesMove(
        auth.actor,
        body.pages.map((id) => ({ id })),
        namedPlace(body)!,
      ),
    );
    if (result.status !== "ok") return throwPagesMoveRefusal(result);
    return Response.json(placePreviewAnswer(result));
  },
);
