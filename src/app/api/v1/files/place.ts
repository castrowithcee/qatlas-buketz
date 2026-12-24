import {
  FILE_CORE_FIELDS,
  fileCursorSchema,
  fileListQuerySchema,
  fileSearchQuerySchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { listFilesPage, type FileField, type FilePlace } from "@/lib/files";

/** The list of the files of a place or the search in it, the same for each kind. */
export async function listPlaceFiles(
  { request, auth }: ApiContext,
  place: FilePlace,
  { search = false } = {},
): Promise<Response> {
  const url = new URL(request.url);
  const { name, ...query } = search
    ? parseQuery(fileSearchQuerySchema, url)
    : { ...parseQuery(fileListQuerySchema, url), name: undefined };
  const page = await listFilesPage(auth.actor, place, {
    name,
    limit: query.limit,
    after: query.cursor ? decodeCursor(query.cursor, fileCursorSchema) : null,
    fields: selectFields(query.fields, FILE_CORE_FIELDS) as FileField[],
  });
  if (!page) throw errors.notFound();
  return listResponse(
    request,
    page.items,
    page.next ? encodeCursor(page.next) : null,
  );
}
