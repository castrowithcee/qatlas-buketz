/**
 * The kinds of objects that can be found. Each one registers in the database (app.search_kind and
 * app.search_source_<kind>, see the migration of the search), the names here have to be the same.
 */
export const SEARCH_KINDS = [
  "task",
  "comment",
  "project",
  "teamspace",
  "file",
  "page",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
