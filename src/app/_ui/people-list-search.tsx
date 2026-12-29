"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PEOPLE_TEXT_MAX_LENGTH } from "@/lib/people/rules";
import { buttonClass } from "./button";
import { controlClass, Select } from "./choice";
import type { Option } from "./option";
import {
  isNarrowed,
  LIST_PARAM,
  PEOPLE_PER_PAGE,
  PEOPLE_SEARCH_FROM,
  peopleListQuery,
  type PeopleListQuery,
} from "./people-list";
import { useSearchAddress } from "./search/use-search-address";

const DATIVE = { Mitglieder: "Mitgliedern", Personen: "Personen" };
type What = keyof typeof DATIVE;

/**
 * Search and filters above a list of people, once there are enough of them. Each of them stands in the address, which the
 * server reads. Without a script it is a form that leads there.
 */
export function PeopleListSearch({
  what,
  query,
  total,
  roles,
  groups,
}: {
  what: What;
  query: PeopleListQuery;
  /** How many match. */
  total: number;
  /** To filter by, as well as the groups. */
  roles?: readonly Option[];
  groups?: readonly Option[];
}) {
  const path = usePathname();
  const address = useSearchAddress(path, query, peopleListQuery, {
    keepsPlace: true,
  });
  const narrowed = isNarrowed(query);
  if (total < PEOPLE_SEARCH_FROM && !narrowed) return null;
  const { state } = address;
  return (
    <div data-wide className="flex min-w-0 flex-col gap-2 text-sm">
      <form
        role="search"
        className="flex min-w-0 flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          address.put(address.text);
        }}
      >
        <input
          type="search"
          name={LIST_PARAM.text}
          aria-label={`${what} durchsuchen`}
          placeholder={
            narrowed ? `${what} durchsuchen` : `${total} ${what} durchsuchen`
          }
          autoComplete="off"
          enterKeyHint="search"
          maxLength={PEOPLE_TEXT_MAX_LENGTH}
          value={address.text}
          className={`${controlClass} flex-1 basis-60 md:max-w-80`}
          onChange={(event) => address.type(event.target.value)}
        />
        {roles && roles.length > 1 && (
          <div className="w-40 max-md:w-32 max-md:grow">
            <Select
              label="Nach Rolle filtern"
              hideLabel
              name={LIST_PARAM.role}
              options={roles}
              empty="Alle Rollen"
              value={state.roleId ?? ""}
              onChange={({ target }) =>
                address.change({ roleId: target.value || null })
              }
            />
          </div>
        )}
        {groups && groups.length > 0 && (
          <div className="w-40 max-md:w-32 max-md:grow">
            <Select
              label="Nach Gruppe filtern"
              hideLabel
              name={LIST_PARAM.group}
              options={groups}
              empty="Alle Gruppen"
              value={state.groupId ?? ""}
              onChange={({ target }) =>
                address.change({ groupId: target.value || null })
              }
            />
          </div>
        )}
        <button type="submit" className="hidden underline noscript:block">
          Suchen
        </button>
      </form>
      <p role="status" className="text-muted text-[0.8125rem] empty:hidden">
        {address.searching
          ? "Suche läuft …"
          : narrowed &&
            (total === 0 ? "Niemand gefunden." : `${total} Treffer`)}
      </p>
    </div>
  );
}

/** The way to the next ones, unless all of them stand there. */
export function MorePeople({
  what,
  query,
  count,
  total,
}: {
  what: What;
  query: PeopleListQuery;
  /** How many stand there. */
  count: number;
  total: number;
}) {
  if (count >= total) return null;
  return (
    <p className="text-muted mt-3 flex flex-wrap items-center gap-3 text-sm">
      {count} von {total} {DATIVE[what]}
      <Link
        href={peopleListQuery(query, count + PEOPLE_PER_PAGE)}
        scroll={false}
        className={buttonClass("quiet")}
      >
        Weitere {what} laden
      </Link>
    </p>
  );
}
