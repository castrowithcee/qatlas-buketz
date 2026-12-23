/** How the projects of a workspace are listed. Without database access, so client components can use it too. */

/** A property of the project; missing values come last in both directions. */
export const PROJECT_SORTS = [
  "name",
  "status",
  "lead",
  "progress",
  "targetDate",
] as const;
export type ProjectSort = (typeof PROJECT_SORTS)[number];
/** A property of the project or a custom field of it. */
export type ProjectOrder = ProjectSort | { fieldId: string };

/** What projects can be counted by, besides a custom field. */
export const PROJECT_GROUPS = ["status", "lead", "responsibleGroup"] as const;
export type ProjectGrouping =
  (typeof PROJECT_GROUPS)[number] | { fieldId: string };

/** Besides a date up to which the target lies. */
export const TARGET_DATE_PERIODS = ["overdue", "none"] as const;
export type TargetDateFilter =
  (typeof TARGET_DATE_PERIODS)[number] | { until: string };

export const PROJECT_ARCHIVE_FILTERS = ["active", "archived", "all"] as const;
export type ProjectArchiveFilter = (typeof PROJECT_ARCHIVE_FILTERS)[number];

/** Whether the target date (YYYY-MM-DD) has passed, by the day in UTC like the filter. */
export const isTargetOverdue = (targetDate: string | null, now = new Date()) =>
  targetDate !== null && targetDate < now.toISOString().slice(0, 10);
