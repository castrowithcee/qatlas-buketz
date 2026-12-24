import {
  boardParamsSchema,
  boardRestorationSchema,
} from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import { namedPlace } from "@/app/api/v1/pages/place";
import { restoreBoard } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const { version, ...target } = await parseBody(
      boardRestorationSchema,
      request,
    );
    const result = await restoreBoard(
      auth.actor,
      boardId,
      requestedVersion(request, version),
      namedPlace(target),
    );
    if (result.status === "restored") return Response.json(result.board);
    if (result.status === "not_found") {
      throw errors.notFound("The board is not in the trash.");
    }
    return throwBoardRefusal(result);
  },
);
