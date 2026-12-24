import { boardVersionCompareQuerySchema } from "@/lib/api/endpoints/board-inhalt";
import { boardParamsSchema } from "@/lib/api/endpoints/boards";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { throwContentRefusal } from "@/app/api/v1/boards/content-answer";
import { compareBoardVersions } from "@/lib/boards";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { boardId } = parseInput(boardParamsSchema, params, "parameter");
    const { from, to } = parseQuery(
      boardVersionCompareQuerySchema,
      new URL(request.url),
    );
    const result = await compareBoardVersions(auth.actor, boardId, from, to);
    if (result.status !== "ok") return throwContentRefusal(result);
    return Response.json(result.comparison);
  },
);
