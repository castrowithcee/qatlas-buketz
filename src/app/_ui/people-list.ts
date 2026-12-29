/** Search and pages of a list of people. All of it stands in the address, from which the server reads the list. */

export const PEOPLE_PER_PAGE = 50;
/** With fewer there is nothing to search. */
export const PEOPLE_SEARCH_FROM = 12;
const SHOWN_MAX = 100_000;

export const LIST_PARAM = {
  text: "suche",
  role: "rolle",
  group: "gruppe",
  shown: "anzahl",
} as const;

export type PeopleListQuery = {
  /** What somebody typed. */
  text: string;
  roleId: string | null;
  groupId: string | null;
};
export type SearchParams = Promise<
  Record<string, string | string[] | undefined>
>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `shown`: how many stand on the page. */
export async function readPeopleList(
  searchParams: SearchParams,
): Promise<PeopleListQuery & { shown: number }> {
  const params = await searchParams;
  const one = (name: string) => {
    const value = params[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  const idOf = (name: string) => (UUID.test(one(name)) ? one(name) : null);
  const shown = Number(one(LIST_PARAM.shown));
  return {
    text: one(LIST_PARAM.text).trim().slice(0, 200),
    roleId: idOf(LIST_PARAM.role),
    groupId: idOf(LIST_PARAM.group),
    shown: Number.isInteger(shown)
      ? Math.min(Math.max(PEOPLE_PER_PAGE, shown), SHOWN_MAX)
      : PEOPLE_PER_PAGE,
  };
}

export const isNarrowed = ({ text, roleId, groupId }: PeopleListQuery) =>
  text !== "" || roleId !== null || groupId !== null;

/** With the question mark. Leads to the first page unless `shown` says how many. */
export function peopleListQuery(
  { text, roleId, groupId }: PeopleListQuery,
  shown?: number,
): string {
  const query = new URLSearchParams();
  if (text) query.set(LIST_PARAM.text, text);
  if (roleId) query.set(LIST_PARAM.role, roleId);
  if (groupId) query.set(LIST_PARAM.group, groupId);
  if (shown) query.set(LIST_PARAM.shown, String(shown));
  return query.size > 0 ? `?${query}` : "";
}
