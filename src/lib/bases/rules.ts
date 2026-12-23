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

/** How many of the links of a field come with the name of what they lead to. */
export const MAX_NAMED_LINKS = 100;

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

export const MAX_CONDITIONS = 50;
export const MAX_CONDITION_VALUES = 50;
export const MAX_SORT_FIELDS = 5;
export const MAX_SUMMARY_FIELDS = 10;
/** How many groups one answer holds. */
export const MAX_GROUPS = 500;

export const BASE_INTERVALS = ["day", "month", "year"] as const;
export type BaseInterval = (typeof BASE_INTERVALS)[number];
