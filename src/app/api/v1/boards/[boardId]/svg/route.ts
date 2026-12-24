import { boardParamsSchema } from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { opening, svgAnswer } from "@/app/api/v1/boards/content-answer";
import { openBoard } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { boardId } = parseInput(boardParamsSchema, params, "parameter");
  const board = await opening(openBoard(auth.actor, boardId));
  if (!board) throw errors.notFound();
  return svgAnswer(board);
});
