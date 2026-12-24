import {
  boardParamsSchema,
  boardPlacePreviewQuerySchema,
} from "@/lib/api/endpoints/boards";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { filesPreviewAnswer } from "@/app/api/v1/pages/files-answer";
import { namedPlace, readerAnswer } from "@/app/api/v1/pages/place";
import type { previewBoardMove } from "@/lib/boards";
import { throwBoardRefusal } from "./refusal";

/** The answer to the preview of a move or of a restoration in another place. */
export async function answerPreview(
  { request, auth, params }: ApiContext,
  preview: typeof previewBoardMove,
): Promise<Response> {
  const { boardId } = parseInput(boardParamsSchema, params, "parameter");
  const target = parseQuery(boardPlacePreviewQuerySchema, new URL(request.url));
  const result = await converting(
    preview(auth.actor, boardId, namedPlace(target)!),
  );
  if (result.status !== "ok") return throwBoardRefusal(result);
  return Response.json({
    newReaders: result.newReaders.map(readerAnswer),
    losingReaders: result.losingReaders.map(readerAnswer),
    files: filesPreviewAnswer(result.files),
  });
}
