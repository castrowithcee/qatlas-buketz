import type { Actor } from "@/lib/auth/actor";
import { checkPeople, getPeople, type PeopleScope } from "@/lib/people";
import { filterPeople } from "./display-options";
import type { FilterGroup, FilterValue } from "./filter";
import type { PersonName } from "./picked-people";

/**
 * A page only reads the names of the people that it shows, never those of everybody who can be chosen. They are added to
 * what it knows as soon as it is clear who that is.
 */
type Source = { people: PersonName[]; peopleScope: PeopleScope };

function withPeople<S extends Source>(source: S, found: PersonName[]): S {
  if (found.length === 0) return source;
  const people = [
    ...source.people,
    ...found.map(({ id, name }) => ({ id, name })),
  ].sort((a, b) => a.name.localeCompare(b.name, "de"));
  return { ...source, people };
}

const unknownTo = ({ people }: Source, ids: readonly string[]) => {
  const known = new Set(people.map(({ id }) => id));
  return ids.filter((id) => !known.has(id));
};

/** With those by whom the filters choose, as far as they can: whoever they cannot stays unknown, and so the value counts for nothing. */
export async function withFilterPeople<S extends Source>(
  actor: Actor,
  source: S,
  groups: FilterGroup[],
  filters: readonly (URLSearchParams | FilterValue)[],
): Promise<S> {
  const ids = unknownTo(source, filterPeople(groups, filters));
  return withPeople(source, await checkPeople(actor, source.peopleScope, ids));
}

/** With those whom the shown objects name. The ids have to come from what the actor has read. */
export async function withNamedPeople<S extends Source>(
  actor: Actor,
  workspaceId: string,
  source: S,
  ids: readonly unknown[],
): Promise<S> {
  const named = ids.filter((id) => typeof id === "string");
  return withPeople(
    source,
    await getPeople(actor, workspaceId, unknownTo(source, named)),
  );
}
