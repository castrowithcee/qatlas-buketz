import { drawingSchema } from "@/lib/api/endpoints/board-inhalt";
import { boardParamsSchema } from "@/lib/api/endpoints/boards";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  opening,
  optionalRevision,
  overviewAnswer,
  throwContentRefusal,
} from "@/app/api/v1/boards/content-answer";
import { openBoard, prepareDrawing, storeWrite } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const board = await opening(openBoard(auth.actor, boardId));
    if (!board) throw errors.notFound();
    return overviewAnswer(request, board);
  },
);

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { boardId } = parseInput(boardParamsSchema, params, "parameter");
      const { revision, ...drawing } = await parseBody(drawingSchema, request);
      const based = optionalRevision(request, revision);
      const result = await opening(
        prepareDrawing(auth.actor, boardId, drawing, based),
      );
      return result.status === "prepared"
        ? { boardId, write: result }
        : throwContentRefusal(result);
    },
  },
  async ({ auth }, { boardId, write }) => {
    const result = await opening(storeWrite(auth.actor, boardId, write));
    if (result.status !== "stored") return throwContentRefusal(result);
    const { added, changed, removed, refs } = result.report;
    const { revision } = result;
    return Response.json({ revision, added, changed, removed, refs });
  },
);
