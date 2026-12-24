import {
  boardParamsSchema,
  boardPlaceSchema,
} from "@/lib/api/endpoints/boards";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import { converting } from "@/app/api/v1/pages/content-answer";
import { filesAnswer } from "@/app/api/v1/pages/files-answer";
import { namedPlace } from "@/app/api/v1/pages/place";
import { moveBoard, prepareBoardMove } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { boardId } = parseInput(boardParamsSchema, params, "parameter");
      const body = await parseBody(boardPlaceSchema, request);
      const target = namedPlace(body)!;
      const version = requestedVersion(request, body.version);
      const { copyLeft } = body;
      const prepared = await prepareBoardMove(
        auth.actor,
        boardId,
        target,
        version,
        copyLeft,
      );
      return { boardId, target, version, options: { copyLeft, prepared } };
    },
  },
  async ({ auth }, { boardId, target, version, options }) => {
    const result = await converting(
      moveBoard(auth.actor, boardId, target, version, options),
    );
    return result.status === "moved"
      ? Response.json({ ...result.board, files: filesAnswer(result.files) })
      : throwBoardRefusal(result);
  },
);
