import { archived } from "@/app/api/v1/bases/answer";
import {
  BASE_IMPORT_CORE_FIELDS,
  baseImportCreationSchema,
  baseImportCursorSchema,
  baseImportListQuerySchema,
} from "@/lib/api/endpoints/base-imports";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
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
import { createBaseImport, listBaseImports } from "@/lib/import/bases";

export const dynamic = "force-dynamic";

const notAllowed = () =>
  errors.forbidden("The account may not edit in this base.");

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      baseImportListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseImports(auth.actor, baseId, {
      limit,
      after: cursor ? decodeCursor(cursor, baseImportCursorSchema) : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw notAllowed();
    }
    const selected = selectFields(fields, BASE_IMPORT_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const body = await parseBody(baseImportCreationSchema, request);
    const result = await createBaseImport(auth.actor, baseId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.import, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw notAllowed();
      case "locked":
      case "restricted":
        throw errors.baseProtected(result.status);
      case "archived":
        throw archived();
    }
  },
);
