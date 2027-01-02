/** What a task may look like. Without database access, so client components can use it too. */

/** From the lowest to the highest. */
export const PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const TASK_SORTS = [
  "createdAt",
  "updatedAt",
  "priority",
  "deadline",
  "position",
] as const;
export type TaskSort = (typeof TASK_SORTS)[number];
/** A property of the task or a custom field. */
export type TaskOrder = TaskSort | { fieldId: string };

/** What the tasks of a project can be counted by, besides a custom field. */
export const TASK_GROUPS = [
  "section",
  "status",
  "assignee",
  "agent",
  "priority",
  "type",
] as const;
export type TaskGrouping = (typeof TASK_GROUPS)[number] | { fieldId: string };

/** What the tasks of a whole workspace can be counted by, besides a custom field. */
export const WORKSPACE_TASK_GROUPS = [
  ...TASK_GROUPS,
  "project",
  "deadline",
  "statusCategory",
] as const;
export type WorkspaceTaskGrouping =
  (typeof WORKSPACE_TASK_GROUPS)[number] | { fieldId: string };

/**
 * Where a deadline lies from now on, each in exactly one period. Days and weeks from Monday to Sunday
 * are those of UTC, like the end of an all-day deadline. past is what is over without being overdue.
 */
export const DEADLINE_PERIODS = [
  "overdue",
  "past",
  "today",
  "thisWeek",
  "nextWeek",
  "later",
] as const;
export type DeadlinePeriod = (typeof DEADLINE_PERIODS)[number];

/**
 * Where a deadline lies from today in UTC: soon is today and tomorrow, week the days after those up
 * to the seventh from today. past is what is over without being overdue.
 */
export const DUE_GROUPS = [
  "overdue",
  "soon",
  "week",
  "later",
  "none",
  "past",
] as const;
export type DueGroup = (typeof DUE_GROUPS)[number];

/** An operation on a task concerns everything below it as well, or this task alone. */
export const SUBTREE_SCOPES = ["subtree", "task"] as const;
export type SubtreeScope = (typeof SUBTREE_SCOPES)[number];
/** How many tasks below another one a single operation takes along. */
export const SUBTREE_MAX_TASKS = 200;

export const SECTION_NAME_MAX_LENGTH = 100;
export const TITLE_MAX_LENGTH = 500;
export const DESCRIPTION_MAX_LENGTH = 100_000;
export const COMMENT_MAX_LENGTH = 50_000;

/** All day as a calendar date (YYYY-MM-DD), or an instant (ISO 8601) with its IANA time zone. */
export type TaskDate = { date: string } | { at: string; timeZone: string };

// PostgreSQL stores neither of them.
const storable = (text: string) => !text.includes("\0") && text.isWellFormed();

/** Trimmed text in one line; null when empty, too long or not storable. */
function normalizeLine(input: string, maxLength: number): string | null {
  const line = input.trim().replace(/\s+/g, " ");
  return line !== "" && line.length <= maxLength && storable(line)
    ? line
    : null;
}
export const normalizeTitle = (input: string) =>
  normalizeLine(input, TITLE_MAX_LENGTH);
export const normalizeSectionName = (input: string) =>
  normalizeLine(input, SECTION_NAME_MAX_LENGTH);

export function isDescription(input: string): boolean {
  return input.length <= DESCRIPTION_MAX_LENGTH && storable(input);
}

export function isComment(input: string): boolean {
  return (
    input.trim() !== "" && input.length <= COMMENT_MAX_LENGTH && storable(input)
  );
}

/** The date as it is stored, an instant in UTC; null when it is no valid date. */
export function normalizeTaskDate(input: TaskDate): TaskDate | null {
  if ("date" in input) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return null;
    const iso = isoOrNull(`${input.date}T00:00:00Z`);
    return iso?.slice(0, 10) === input.date ? { date: input.date } : null;
  }
  // Without an offset the instant would depend on the time zone of the server.
  if (!/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(input.at)) return null;
  const at = isoOrNull(input.at);
  return at && isTimeZone(input.timeZone)
    ? { at, timeZone: input.timeZone }
    : null;
}

function isoOrNull(value: string): string | null {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return null;
  const year = time.getUTCFullYear();
  return year >= 1 && year <= 9999 ? time.toISOString() : null;
}

function isTimeZone(name: string): boolean {
  // Intl also takes offsets such as +01:00, which know no daylight saving time.
  if (!/^[A-Za-z]/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
