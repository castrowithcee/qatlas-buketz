import {
  BASE_FIELD_OPTION_CORE_FIELDS,
  baseFieldCursorSchema,
  baseFieldOptionCreationSchema,
  baseFieldOptionListQuerySchema,
  baseFieldParamsSchema,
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
import { createBaseFieldOption, listBaseFieldOptions } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      baseFieldOptionListQuerySchema,
      new URL(request.url),
    );
    const fields = selectFields(query.fields, BASE_FIELD_OPTION_CORE_FIELDS);
    const page = await listBaseFieldOptions(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      {
        limit: query.limit,
        after: query.cursor
          ? decodeCursor(query.cursor, baseFieldCursorSchema)
          : null,
      },
    );
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((option) => project(option, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId, fieldId } = parseInput(
      baseFieldParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseFieldOptionCreationSchema, request);
    const result = await createBaseFieldOption(
      auth.actor,
      baseId,
      tableId,
      fieldId,
      body,
    );
    if (result.status !== "created") return throwBaseFieldRefusal(result);
    return Response.json(result.option, { status: 201 });
  },
);
