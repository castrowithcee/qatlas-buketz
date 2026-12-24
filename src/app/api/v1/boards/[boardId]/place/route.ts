import {
  boardParamsSchema,
  boardPlaceSchema,
} from "@/lib/api/endpoints/boards";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import { namedPlace } from "@/app/api/v1/pages/place";
import { moveBoard } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const { version, ...target } = await parseBody(boardPlaceSchema, request);
    const result = await moveBoard(
      auth.actor,
      boardId,
      namedPlace(target)!,
      requestedVersion(request, version),
    );
    return result.status === "moved"
      ? Response.json(result.board)
      : throwBoardRefusal(result);
  },
);
