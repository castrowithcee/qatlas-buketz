import {
  boardVersionParamsSchema,
  boardVersionRestorationSchema,
} from "@/lib/api/endpoints/board-inhalt";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  opening,
  optionalRevision,
  replacedAnswer,
  throwContentRefusal,
} from "@/app/api/v1/boards/content-answer";
import { prepareBoardRestoration, storeWrite } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { boardId, number } = parseInput(
        boardVersionParamsSchema,
        params,
        "parameter",
      );
      const body = await parseBody(boardVersionRestorationSchema, request);
      const revision = optionalRevision(request, body.revision);
      const result = await opening(
        prepareBoardRestoration(auth.actor, boardId, number, revision),
      );
      return result.status === "prepared"
        ? { boardId, write: result }
        : throwContentRefusal(result);
    },
  },
  async ({ auth }, { boardId, write }) => {
    const result = await opening(storeWrite(auth.actor, boardId, write));
    return result.status === "stored"
      ? replacedAnswer(result)
      : throwContentRefusal(result);
  },
);
