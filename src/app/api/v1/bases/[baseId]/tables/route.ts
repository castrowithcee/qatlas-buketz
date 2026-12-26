import {
  BASE_TABLE_CORE_FIELDS,
  baseParamsSchema,
  baseTableCreationSchema,
  baseTableCursorSchema,
  baseTableListQuerySchema,
} from "@/lib/api/endpoints/bases";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { throwBaseTableRefusal } from "@/app/api/v1/bases/answer";
import { createBaseTable, listBaseTables } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const query = parseQuery(baseTableListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, BASE_TABLE_CORE_FIELDS);
    const page = await listBaseTables(auth.actor, baseId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseTableCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((table) => project(table, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const body = await parseBody(baseTableCreationSchema, request);
    const result = await createBaseTable(auth.actor, baseId, body);
    if (result.status !== "created") return throwBaseTableRefusal(result);
    return Response.json(result.table, { status: 201 });
  },
);
