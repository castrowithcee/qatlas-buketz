import {
  BASE_FIELD_CORE_FIELDS,
  baseFieldCreationSchema,
  baseFieldCursorSchema,
  baseFieldListQuerySchema,
  baseFieldTableParamsSchema,
} from "@/lib/api/endpoints/base-fields";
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
import { throwBaseFieldRefusal } from "@/app/api/v1/bases/answer";
import { createBaseField, listBaseFields } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(baseFieldListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, BASE_FIELD_CORE_FIELDS);
    const page = await listBaseFields(auth.actor, baseId, tableId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseFieldCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((field) => project(field, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseFieldCreationSchema, request);
    const result = await createBaseField(auth.actor, baseId, tableId, body);
    if (result.status !== "created") return throwBaseFieldRefusal(result);
    return Response.json(result.field, { status: 201 });
  },
);
