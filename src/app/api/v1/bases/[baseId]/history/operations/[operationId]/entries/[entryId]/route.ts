import { throwBaseHistoryRefusal } from "@/app/api/v1/bases/history";
import { baseHistoryChangeParamsSchema } from "@/lib/api/endpoints/base-history";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getBaseHistoryChange } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, operationId, entryId } = parseInput(
    baseHistoryChangeParamsSchema,
    params,
    "parameter",
  );
  const result = await getBaseHistoryChange(
    auth.actor,
    baseId,
    operationId,
    entryId,
  );
  if (result.status !== "ok") return throwBaseHistoryRefusal(result);
  if (!result.change) throw errors.notFound();
  return Response.json(result.change);
});
