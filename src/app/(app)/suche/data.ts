import { cache } from "react";
import {
  utcDay,
  searchFilter,
  searchGroups,
  readSearch,
} from "@/app/_ui/search/address";
import { searchCursorSchema } from "@/lib/api/endpoints/suche";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { getSearchChoices, search } from "@/lib/search";

const PAGE = 25;

/** Shared by the layout and the page of one request, so that nothing is read twice. */
export const searchChoices = cache(getSearchChoices);

/** The hits for the query of an address. Throws for a cursor that is none. */
export async function loadHits(
  actor: Actor,
  query: URLSearchParams,
  after: string | null,
) {
  const groups = searchGroups(await searchChoices(actor));
  const state = readSearch(query, groups);
  const today = utcDay(Date.now());
  const { items, next, counts, notes } = await search(actor, {
    text: state.text,
    filter: searchFilter(state, today),
    limit: PAGE,
    after: after === null ? null : decodeCursor(after, searchCursorSchema),
    counts: after === null,
  });
  return {
    groups,
    state,
    today,
    first: {
      items,
      next: next && encodeCursor(next),
    },
    counts,
    notes,
  };
}
