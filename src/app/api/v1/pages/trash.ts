import {
  PAGE_TRASH_RESPONSE_FIELDS,
  pageTrashCursorSchema,
  pageTrashListQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { listTrashedPages, type PagePlace } from "@/lib/pages";

/** The trash of the pages of a project, teamspace or personal area. */
export async function listPlaceTrash(
  { request, auth }: ApiContext,
  place: PagePlace,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    pageTrashListQuerySchema,
    new URL(request.url),
  );
  const page = await listTrashedPages(auth.actor, place, {
    limit,
    after: cursor ? decodeCursor(cursor, pageTrashCursorSchema) : null,
  });
  switch (page.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
  }
  const selected = selectFields(fields, PAGE_TRASH_RESPONSE_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
}
