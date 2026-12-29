import type { ReactNode } from "react";
import type { FoundPerson } from "@/lib/people/rules";
import { findOptions } from "./option";
import { PeopleProvider, type FindPeople } from "./people-search";

const PAGE = 20;

/** For tests: a server that finds these people by their name or group, the acting account and the last ones first. */
export function finderOf(
  people: (Pick<FoundPerson, "id" | "name"> & Partial<FoundPerson>)[],
  me = "me",
): FindPeople {
  return async (_scope, { text, recent, after }) => {
    const rank = ({ id }: { id: string }) =>
      id === me ? -1 : recent.includes(id) ? recent.indexOf(id) : 100;
    const found = findOptions(
      people.map(({ groups = [], ...person }) => ({
        email: null,
        external: false,
        ...person,
        groups,
        detail: groups.map(({ name }) => name).join(", "),
      })),
      text,
    ).toSorted((a, b) => (text ? 0 : rank(a) - rank(b)));
    const start = after?.rank ?? 0;
    const end = start + PAGE;
    return {
      items: found
        .slice(start, end)
        .map(({ id, name, email, groups, external }) => ({
          id,
          name,
          email,
          groups,
          external,
        })),
      next: end < found.length ? { rank: end, name: "", id: "" } : null,
    };
  };
}

/** For tests: around what offers people. */
export const WithPeople = ({
  find,
  children,
}: {
  find: FindPeople;
  children: ReactNode;
}) => (
  <PeopleProvider accountId="me" find={find}>
    {children}
  </PeopleProvider>
);
