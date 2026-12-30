/**
 * The kinds of objects that can be found. Each one registers in the database (app.search_kind and
 * app.search_source_<kind>, see the migration of the search), the names here have to be the same. A
 * kind with a trash registers that there as well (app.search_kind.has_trash and
 * app.search_trash_source_<kind>). Only there is shared_page: the entry of a page with values of fields for whoever only
 * has a share of it, which the search gives as a page. Only messages of the chat have an index of their own, see
 * messages.ts.
 */
export const SEARCH_KINDS = [
  "task",
  "comment",
  "project",
  "teamspace",
  "base",
  "personal",
  "file",
  "page",
  "board",
  "base_table",
  "base_field",
  "base_entry",
  "base_app",
  "message",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/** Those that are only found in the trash. */
export const TRASH_ONLY_KINDS: readonly SearchKind[] = [
  "base_table",
  "base_field",
];

/** More objects of a kind than this are only "more than". The same number as in app.search. */
export const SEARCH_MAX_COUNT = 1000;

/** How many people stand before the other hits. */
export const PEOPLE_BESIDE = 3;
