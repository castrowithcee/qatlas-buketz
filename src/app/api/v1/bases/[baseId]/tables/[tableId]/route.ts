import {
  baseTableChangeSchema,
  baseTableParamsSchema,
} from "@/lib/api/endpoints/bases";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseTableRefusal } from "@/app/api/v1/bases/answer";
import { changeBaseTable, getBaseTable } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, tableId } = parseInput(
    baseTableParamsSchema,
    params,
    "parameter",
  );
  const table = await getBaseTable(auth.actor, baseId, tableId);
  if (!table) throw errors.notFound();
  return Response.json(table);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseTableParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      baseTableChangeSchema,
      request,
    );
    const result = await changeBaseTable(auth.actor, baseId, tableId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") return throwBaseTableRefusal(result);
    return Response.json(result.table);
  },
);
