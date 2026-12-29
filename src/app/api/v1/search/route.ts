import {
  SEARCH_CORE_FIELDS,
  searchCursorSchema,
  searchQuerySchema,
} from "@/lib/api/endpoints/suche";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { search } from "@/lib/search";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ request, auth }) => {
  const {
    q,
    limit,
    cursor,
    fields: requested,
    project: projectId,
    state,
    workspace,
    place,
    shared,
    kind,
    person,
    status,
    label,
    agent,
    pageType,
    page: below,
    from,
    until,
    archived,
    titleOnly,
  } = parseQuery(searchQuerySchema, new URL(request.url));
  const fields = selectFields(requested, SEARCH_CORE_FIELDS);
  const page = await search(auth.actor, {
    text: q ?? "",
    projectId,
    filter: {
      deleted: state === "deleted",
      workspace,
      place,
      shared,
      kind,
      person,
      status,
      label,
      agent,
      pageType,
      page: below,
      from,
      until,
      archived,
      titleOnly,
    },
    limit,
    after: cursor ? decodeCursor(cursor, searchCursorSchema) : null,
    counts: !cursor,
  });
  return listResponse(
    request,
    page.items.map((hit) => project(hit, fields)),
    page.next ? encodeCursor(page.next) : null,
    { ...(page.counts ? { counts: page.counts } : {}), notes: page.notes },
  );
});
