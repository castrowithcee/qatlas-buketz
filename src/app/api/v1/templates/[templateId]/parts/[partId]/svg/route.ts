import { templatePartParamsSchema } from "@/lib/api/endpoints/templates";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { svgAnswer } from "@/app/api/v1/boards/content-answer";
import { throwPartRefusal } from "@/app/api/v1/templates/refusal";
import { openTemplateBoard } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { templateId, partId } = parseInput(
    templatePartParamsSchema,
    params,
    "parameter",
  );
  const board = await openTemplateBoard(auth.actor, templateId, partId);
  return board.status === "ok" ? svgAnswer(board) : throwPartRefusal(board);
});
