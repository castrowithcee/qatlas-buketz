import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  BASE_APP_CORE_FIELDS,
  baseAppCreationSchema,
  baseAppListQuerySchema,
} from "@/lib/api/endpoints/apps";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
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
import { createBaseApp, listBaseApps } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const query = parseQuery(baseAppListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, BASE_APP_CORE_FIELDS);
    const page = await listBaseApps(auth.actor, baseId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, positionCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((app) => project(app, fields)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { document, page, ...body } = await parseBody(
      baseAppCreationSchema,
      request,
    );
    const result = await createBaseApp(auth.actor, baseId, {
      ...body,
      ...(page ? { page } : { document }),
    });
    if (result.status !== "created") return throwBaseAppRefusal(result);
    return Response.json(result.app, { status: 201 });
  },
);
