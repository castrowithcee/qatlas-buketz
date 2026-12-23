import {
  PAGE_IMPORT_CORE_FIELDS,
  pageImportCreationSchema,
  pageImportCursorSchema,
  pageImportListQuerySchema,
} from "@/lib/api/endpoints/seitenimport";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { createPageImport, listPageImports } from "@/lib/import/pages";
import type { PagePlace } from "@/lib/pages/read";

/** The imports of pages of a place, the same for each kind. */

const NOT_ALLOWED = "The account may not edit in this place.";

export async function listPlacePageImports(
  { request, auth }: ApiContext,
  place: PagePlace,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    pageImportListQuerySchema,
    new URL(request.url),
  );
  const page = await listPageImports(auth.actor, place, {
    limit,
    after: cursor ? decodeCursor(cursor, pageImportCursorSchema) : null,
  });
  switch (page.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(NOT_ALLOWED);
  }
  const selected = selectFields(fields, PAGE_IMPORT_CORE_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
}

export async function createPlacePageImport(
  { request, auth }: ApiContext,
  place: PagePlace,
): Promise<Response> {
  const { source } = await parseBody(pageImportCreationSchema, request);
  const result = await createPageImport(auth.actor, place, source);
  switch (result.status) {
    case "created":
      return Response.json(result.import, { status: 201 });
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden(NOT_ALLOWED);
    case "archived":
      throw errors.conflict(
        "An archived place takes no page.",
        "place",
        "Bring the place back first.",
      );
  }
}
