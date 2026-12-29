import { cache } from "react";
import {
  CHANNEL,
  PEOPLE_TAB,
  PERSON,
  utcDay,
  searchFilter,
  searchGroups,
  readSearch,
  STATE,
} from "@/app/_ui/search/address";
import {
  personHitCursorSchema,
  searchCursorSchema,
} from "@/lib/api/endpoints/suche";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { checkPeople } from "@/lib/people";
import {
  besideHits,
  getChannelChoices,
  getSearchChoices,
  PEOPLE_BESIDE,
  search,
  searchPeople,
} from "@/lib/search";
import { shownPerson, type AnyHit } from "@/app/_ui/search/shown-person";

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
  const [named, channels] = await Promise.all([
    checkPeople(actor, { kind: "search_filter" }, query.getAll(PERSON)),
    // Messages have no trash.
    trash ? [] : getChannelChoices(actor, query.getAll(CHANNEL)),
  ]);
  // Nobody finds a page in the trash through a share.
  const groups = searchGroups(
    trash ? { ...choices, shared: false } : choices,
    named,
    channels,
  ).filter(({ id }) => !trash || id !== STATE);
  const state = readSearch(query, groups, trash);
  const today = utcDay(Date.now());
  const { text } = state;
  const filter = searchFilter(state, today);
  const isFirst = after === null;
  const ofPeople = state.tab === PEOPLE_TAB;
  const [found, people] = await Promise.all([
    ofPeople && !isFirst
      ? null
      : search(actor, {
          text,
          filter,
          limit: PAGE,
          after: isFirst ? null : decodeCursor(after, searchCursorSchema),
          counts: isFirst,
        }),
    !ofPeople && !isFirst
      ? null
      : searchPeople(actor, {
          text,
          filter,
          limit: ofPeople
            ? PAGE
            : state.tab === null && text
              ? PEOPLE_BESIDE
              : 0,
          after: isFirst ? null : decodeCursor(after, personHitCursorSchema),
          counts: isFirst,
        }),
  ]);
  // Buttons and messages name it as well.
  const hits: AnyHit[] = (found?.items ?? []).map((hit) => ({
    ...hit,
    title: hit.title || "Ohne Namen",
  }));
  const persons = !people
    ? []
    : ofPeople
      ? people.items
      : besideHits(people, hits.length);
  const next = ofPeople ? people?.next : found?.next;
  return {
    groups,
    state,
    today,
    first: {
      items: [...persons.map(shownPerson), ...hits],
      next: next ? encodeCursor(next) : null,
    },
    counts: found?.counts &&
      people && { ...found.counts, people: people.count },
    notes: found?.notes ?? [],
  };
}
