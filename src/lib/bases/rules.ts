/**
 * What a base and its tables may look like: named and described like a teamspace. Without database
 * access, so client components can use it too.
 */
export {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH as BASE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH as BASE_NAME_MAX_LENGTH,
  normalizeTeamspaceDescription as normalizeBaseDescription,
  normalizeTeamspaceName as normalizeBaseName,
} from "@/lib/teamspaces/rules";

/** How many entries of a table one call may write. */
export const MAX_WRITTEN_ENTRIES = 1000;

/** Of one field, as far as an import or a conversion adds them. */
export const MAX_FIELD_OPTIONS = 1_000;

/** How many of the links of a field come with the name of what they lead to. */
export const MAX_NAMED_LINKS = 100;

/** What a lookup makes of the values it reads through the links of an entry. */
export const LOOKUP_AGGREGATIONS = [
  "count",
  "sum",
  "average",
  "min",
  "max",
  "list",
] as const;
export type LookupAggregation = (typeof LOOKUP_AGGREGATIONS)[number];
/** How many values a list has at most. */
export const MAX_LOOKUP_VALUES = 100;

/** How a filter compares the value of a field: eq and ne take the empty value as well. */
export const BASE_COMPARISONS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
] as const;
export type BaseComparison = (typeof BASE_COMPARISONS)[number];

/** Whether all conditions have to be met or one of them is enough. */
export const BASE_MATCHES = ["all", "any"] as const;
export type BaseMatch = (typeof BASE_MATCHES)[number];

/** Of a filter, those of its groups included. */
export const MAX_CONDITIONS = 50;
export const MAX_CONDITION_VALUES = 50;
export const MAX_SORT_FIELDS = 5;
export const MAX_SUMMARY_FIELDS = 10;
/** How many groups one answer holds. */
export const MAX_GROUPS = 500;
/** How many entries readBaseEntries returns. */
export const MAX_WINDOW_ENTRIES = 200;

export const BASE_INTERVALS = ["day", "month", "year"] as const;
export type BaseInterval = (typeof BASE_INTERVALS)[number];

export const BASE_VIEW_PRESENTATIONS = [
  "table",
  "list",
  "gallery",
  "board",
] as const;
export type BaseViewPresentation = (typeof BASE_VIEW_PRESENTATIONS)[number];

/** Made for places on a page. They stay when their block goes, so many more than anybody needs. */
export const MAX_PAGE_VIEWS = 500;

/** Ends of a link in the diagram of the relations that are not a table. */
export const DIAGRAM_KINDS = ["task", "project", "page", "hidden"] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

/** Highest coordinate of a card of that diagram, as in the database. */
export const DIAGRAM_MAX = 20_000;

/** How large the cards of a gallery are. */
export const CARD_SIZES = ["small", "medium", "large"] as const;
export type CardSize = (typeof CARD_SIZES)[number];
