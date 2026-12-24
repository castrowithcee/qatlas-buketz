import {
  boardDuplicateSchema,
  boardParamsSchema,
} from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { opening } from "@/app/api/v1/boards/content-answer";
import { throwBoardRefusal } from "@/app/api/v1/boards/refusal";
import { converting } from "@/app/api/v1/pages/content-answer";
import { namedPlace } from "@/app/api/v1/pages/place";
import { duplicateBoard, prepareDuplicate } from "@/lib/boards";
import { discardCopies } from "@/lib/files";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";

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
      if (result.status === "too_much_to_copy") {
        throw errors.conflict(
          `Nothing was created. One call copies at most ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together.`,
          undefined,
          "Duplicate it in its own place, or remove images there first.",
        );
      }
      return result.status === "prepared" ? result : throwBoardRefusal(result);
    },
    discard: ({ auth }, { copies }) => discardCopies(auth.actor, copies),
  },
  async ({ auth }, duplicate) => {
    const result = await converting(duplicateBoard(auth.actor, duplicate));
    return result.status === "created"
      ? Response.json(result.board, { status: 201 })
      : throwBoardRefusal(result);
  },
);
