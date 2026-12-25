import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import {
  baseHistoryLineParamsSchema,
  baseUndoSchema,
} from "@/lib/api/endpoints/base-history";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import { MAX_WRITTEN_ENTRIES, undoBaseHistory, undoSize } from "@/lib/bases";

export const dynamic = "force-dynamic";

/** One change per entry, like in a call for many. What the body has wrong is refused later. */
async function countUndone({ request }: ApiContext): Promise<number> {
  const body = await request
    .clone()
    .json()
    .catch(() => null);
  const size = undoSize(String(body?.state));
  return Math.min(Math.max(size, 1), MAX_WRITTEN_ENTRIES);
}

export const POST = apiRoute(
  { access: "any", changes: countUndone },
  async ({ request, auth, params }) => {
    const { baseId, lineId } = parseInput(
      baseHistoryLineParamsSchema,
      params,
      "parameter",
    );
    const { operation, state } = await parseBody(baseUndoSchema, request);
    const result = await undoBaseHistory(auth.actor, baseId, {
      lineId,
      operationId: operation,
      state,
    });
    if (result.status !== "ok") return throwBaseHistoryRefusal(result);
    return Response.json(result.undo);
  },
);
