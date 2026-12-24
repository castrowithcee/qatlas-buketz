import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import {
  BASE_VIEW_CORE_FIELDS,
  baseViewCreationSchema,
  baseViewListQuerySchema,
} from "@/lib/api/endpoints/base-views";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  positionCursorSchema,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { baseViewRefusal } from "@/app/api/v1/bases/answer";
import { createBaseView, listBaseViews } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      baseViewListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseViews(auth.actor, baseId, tableId, {
      limit,
      after: cursor ? decodeCursor(cursor, positionCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, BASE_VIEW_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((view) => project(view, selected)),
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
    const body = await parseBody(baseViewCreationSchema, request);
    const result = await createBaseView(auth.actor, baseId, tableId, body);
    if (result.status !== "created") throw baseViewRefusal(result);
    return Response.json(result.view, { status: 201 });
  },
);
