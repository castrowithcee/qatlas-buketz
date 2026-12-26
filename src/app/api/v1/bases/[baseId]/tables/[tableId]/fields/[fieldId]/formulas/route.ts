import {
  BASE_FORMULA_USE_CORE_FIELDS,
  baseFieldParamsSchema,
  baseFormulaUseCursorSchema,
  baseFormulaUseListQuerySchema,
} from "@/lib/api/endpoints/base-fields";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listFormulasUsing } from "@/lib/bases";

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
      baseFormulaUseListQuerySchema,
      new URL(request.url),
    );
    const page = await listFormulasUsing(auth.actor, baseId, tableId, fieldId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseFormulaUseCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, BASE_FORMULA_USE_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, fields)),
      page.next ? encodeCursor(page.next) : null,
      { hidden: page.hidden },
    );
  },
);
