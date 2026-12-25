import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import {
  baseHistoryLineParamsSchema,
  baseUndoPreviewQuerySchema,
} from "@/lib/api/endpoints/base-history";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { previewBaseUndo } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, lineId } = parseInput(
      baseHistoryLineParamsSchema,
      params,
      "parameter",
    );
    const { operation } = parseQuery(
      baseUndoPreviewQuerySchema,
      new URL(request.url),
    );
    const result = await previewBaseUndo(auth.actor, baseId, {
      lineId,
      operationId: operation,
    });
    if (result.status !== "ok") return throwBaseHistoryRefusal(result);
    return Response.json(result.preview);
  },
);
