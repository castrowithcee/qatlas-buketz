import { elementParamsSchema } from "@/lib/api/endpoints/board-inhalt";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { elementAnswer, opening } from "@/app/api/v1/boards/content-answer";
import { openBoard } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { boardId, elementId } = parseInput(
    elementParamsSchema,
    params,
    "parameter",
  );
  const board = await opening(openBoard(auth.actor, boardId));
  if (!board) throw errors.notFound();
  return elementAnswer(board, elementId);
});
