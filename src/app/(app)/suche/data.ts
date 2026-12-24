import { cache } from "react";
import {
  utcDay,
  searchFilter,
  searchGroups,
  readSearch,
  STATE,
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
  /** The page of the trash, where the state is not to be chosen. */
  trash = false,
) {
  const choices = await searchChoices(actor);
  // Nobody finds a page in the trash through a share.
  const groups = searchGroups(
    trash ? { ...choices, shared: false } : choices,
  ).filter(({ id }) => !trash || id !== STATE);
  const state = readSearch(query, groups, trash);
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
      // Buttons and messages name it as well.
      items: items.map((hit) => ({ ...hit, title: hit.title || "Ohne Namen" })),
      next: next && encodeCursor(next),
    },
    counts,
    notes,
  };
}
