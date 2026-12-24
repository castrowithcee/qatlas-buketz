import {
  boardDuplicateSchema,
  boardParamsSchema,
} from "@/lib/api/endpoints/boards";
import { ApiError } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { opening } from "@/app/api/v1/boards/content-answer";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import { namedPlace } from "@/app/api/v1/pages/place";
import { duplicateBoard, prepareDuplicate } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { boardId } = parseInput(boardParamsSchema, params, "parameter");
      const { name, ...target } = await parseBody(
        boardDuplicateSchema,
        request,
      );
      const result = await opening(
        prepareDuplicate(auth.actor, boardId, {
          name,
          target: namedPlace(target),
        }),
      );
      if (result.status === "has_images") {
        throw new ApiError({
          status: 422,
          code: "has_images",
          message:
            "Nothing was created. The board shows images, whose files stay in its place.",
          next: "Duplicate it in its own place, or remove the images there first.",
        });
      }
      return result.status === "prepared" ? result : throwBoardRefusal(result);
    },
  },
  async ({ auth }, duplicate) => {
    const result = await duplicateBoard(auth.actor, duplicate);
    return result.status === "created"
      ? Response.json(result.board, { status: 201 })
      : throwBoardRefusal(result);
  },
);
