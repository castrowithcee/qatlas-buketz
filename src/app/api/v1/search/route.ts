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
import { besideHits, PEOPLE_BESIDE, search, searchPeople } from "@/lib/search";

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
    people: withPeople,
  } = parseQuery(searchQuerySchema, new URL(request.url));
  const fields = selectFields(requested, SEARCH_CORE_FIELDS);
  const text = q ?? "";
  const filter = {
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
  };
  const [page, people] = await Promise.all([
    search(auth.actor, {
      text,
      projectId,
      filter,
      limit,
      after: cursor ? decodeCursor(cursor, searchCursorSchema) : null,
      counts: !cursor,
    }),
    withPeople && !cursor && text.trim()
      ? searchPeople(auth.actor, {
          text,
          filter,
          limit: PEOPLE_BESIDE,
          counts: true,
        })
      : null,
  ]);
  return listResponse(
    request,
    page.items.map((hit) => project(hit, fields)),
    page.next ? encodeCursor(page.next) : null,
    {
      ...(page.counts ? { counts: page.counts } : {}),
      ...(people && {
        people: {
          data: besideHits(people, page.items.length),
          count: people.count,
        },
      }),
      notes: page.notes,
    },
  );
});
