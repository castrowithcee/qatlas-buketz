import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import { baseUndoParamsSchema } from "@/lib/api/endpoints/base-history";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getBaseUndo } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, undoId } = parseInput(
    baseUndoParamsSchema,
    params,
    "parameter",
  );
  const result = await getBaseUndo(auth.actor, baseId, undoId);
  if (result.status !== "ok") return throwBaseHistoryRefusal(result);
  if (!result.undo) throw errors.notFound();
  return Response.json(result.undo);
});
