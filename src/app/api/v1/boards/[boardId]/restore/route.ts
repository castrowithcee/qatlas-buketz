import {
  boardParamsSchema,
  boardRestorationSchema,
} from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import { converting } from "@/app/api/v1/pages/content-answer";
import { filesAnswer } from "@/app/api/v1/pages/files-answer";
import { namedPlace } from "@/app/api/v1/pages/place";
import { prepareBoardReturn, restoreBoard } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { boardId } = parseInput(boardParamsSchema, params, "parameter");
      const body = await parseBody(boardRestorationSchema, request);
      const version = requestedVersion(request, body.version);
      // Where it was, no file changes its place.
      const target = namedPlace(body);
      if (!target) return { boardId, version };
      const { copyLeft } = body;
      const prepared = await prepareBoardReturn(
        auth.actor,
        boardId,
        target,
        version,
        copyLeft,
      );
      return { boardId, target, version, options: { copyLeft, prepared } };
    },
  },
  async ({ auth }, { boardId, version, target, options }) => {
    const result = await converting(
      restoreBoard(auth.actor, boardId, version, target, options),
    );
    if (result.status === "restored") {
      return Response.json({
        ...result.board,
        files: filesAnswer(result.files),
      });
    }
    if (result.status === "not_found") {
      throw errors.notFound("The board is not in the trash.");
    }
    return throwBoardRefusal(result);
  },
);
