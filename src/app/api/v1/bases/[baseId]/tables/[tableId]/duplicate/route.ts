import {
  baseTableDuplicationSchema,
  baseTableParamsSchema,
} from "@/lib/api/endpoints/bases";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { throwBaseTableRefusal } from "@/app/api/v1/bases/answer";
import { duplicateBaseTable } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseTableParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseTableDuplicationSchema, request);
    const result = await duplicateBaseTable(auth.actor, baseId, tableId, body);
    if (result.status !== "created") return throwBaseTableRefusal(result);
    return Response.json(result.table, { status: 201 });
  },
);
