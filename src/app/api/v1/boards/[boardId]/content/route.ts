import { boardParamsSchema } from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  fileAnswer,
  opening,
  replacedAnswer,
  throwContentRefusal,
} from "@/app/api/v1/boards/content-answer";
import { converting } from "@/app/api/v1/pages/content-answer";
import { MAX_FILE_BYTES } from "@/lib/boards/format/limits";
import { discardFile, openBoard, prepareFile, storeFile } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { boardId } = parseInput(boardParamsSchema, params, "parameter");
  const board = await opening(openBoard(auth.actor, boardId));
  if (!board) throw errors.notFound();
  return fileAnswer(board);
});

export const PUT = apiRoute(
  {
    access: "any",
    maxBytes: MAX_FILE_BYTES,
    prepare: async ({ request, auth, params }) => {
      const { boardId } = parseInput(boardParamsSchema, params, "parameter");
      const revision = requestedVersion(request, undefined, "revision");
      const file = await request.text();
      const result = await opening(
        prepareFile(auth.actor, boardId, file, revision),
      );
      return result.status === "prepared"
        ? { boardId, file: result }
        : throwContentRefusal(result);
    },
    discard: ({ auth }, { file }) => discardFile(auth.actor, file),
  },
  async ({ auth }, { boardId, file }) => {
    const result = await opening(
      converting(storeFile(auth.actor, boardId, file)),
    );
    return result.status === "stored"
      ? replacedAnswer(result)
      : throwContentRefusal(result);
  },
);
