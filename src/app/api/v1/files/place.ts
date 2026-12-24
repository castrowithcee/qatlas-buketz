import {
  FILE_CORE_FIELDS,
  fileCursorSchema,
  fileListQuerySchema,
  fileSearchQuerySchema,
} from "@/lib/api/endpoints/dateien";
import { namedPlace } from "@/app/api/v1/pages/place";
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

/** The place named by a body that holds one of the four ids; undefined without one. */
export const namedFilePlace = ({
  baseId,
  ...others
}: Parameters<typeof namedPlace>[0] & { baseId?: string }):
  FilePlace | undefined =>
  baseId ? { kind: "base", id: baseId } : namedPlace(others);

/** The other way round, as answers name a place. */
export const placeIds = ({ kind, id }: FilePlace) => ({
  projectId: kind === "project" ? id : null,
  teamspaceId: kind === "teamspace" ? id : null,
  personalId: kind === "personal" ? id : null,
  baseId: kind === "base" ? id : null,
});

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
