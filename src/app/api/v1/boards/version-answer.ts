import { boardVersionParamsSchema } from "@/lib/api/endpoints/board-inhalt";
import { parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import { openBoardVersion, type OpenBoard } from "@/lib/boards";
import { throwContentRefusal } from "./content-answer";

/** What a version of a board holds, in one of the ways the board itself is read. */
export async function answerVersion(
  { auth, params }: ApiContext,
  answer: (board: OpenBoard) => Response,
): Promise<Response> {
  const { boardId, number } = parseInput(
    boardVersionParamsSchema,
    params,
    "parameter",
  );
  const result = await openBoardVersion(auth.actor, boardId, number);
  return result.status === "ok" ? answer(result) : throwContentRefusal(result);
}
