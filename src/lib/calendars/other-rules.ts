import { addMonths } from "@/lib/tasks/calendar-days";

/** What holds for the calendars of others. Without database access, so client components can use it too. */

/** The database holds it as well, see app.add_other_calendar. */
export const MAX_OTHER_CALENDARS = 10;
export const OTHER_CALENDAR_NAME_MAX = 100;
/** Of each calendar in one answer, and the days that this answer covers. */
export const MAX_SHOWN_DATES = 2_000;
export const MAX_SHOWN_DAYS = 62;
/** How often one person may have calendars fetched at once, by entering one or by asking for it. */
export const OTHER_CALENDAR_RATE_LIMIT = { window: 3600, max: 30 };

/** Why a calendar could not be brought up to date. What it showed before stays. */
export const OTHER_CALENDAR_ERRORS = [
  "unreachable",
  "insecure",
  "timeout",
  "too-many-redirects",
  "http-error",
  "too-large",
  /** What is behind the address is no calendar, or only a part of one. */
  "not-calendar",
  /** Its dates could not be worked out in time. */
  "too-complex",
  /** A service of Qatlas One itself does not answer. */
  "service-unavailable",
  /** The secret of the server has changed since: only entering it again helps. */
  "address-unreadable",
] as const;
export type OtherCalendarError = (typeof OTHER_CALENDAR_ERRORS)[number];

const SYNC_MS = 30 * 60_000;
/** How many rounds of 30 minutes the next try is away, by how often it failed before. */
const FAILURE_ROUNDS = [1, 2, 4, 8, 16, 32, 48];

/**
 * When the round comes that is this many away. Its place within the half hour follows from the address alone, so that
 * all who have a calendar share one fetch, and none of them can see from the times that there are others.
 */
export function syncRound(addressHash: string, now: number, rounds: number) {
  const offset = Number.parseInt(addressHash.slice(0, 8), 16) % SYNC_MS;
  return new Date(
    (Math.floor((now - offset) / SYNC_MS) + rounds) * SYNC_MS + offset,
  );
}
export const roundsAfterFailures = (addressHash: string, now: number) =>
  FAILURE_ROUNDS.map((rounds) => syncRound(addressHash, now, rounds));

/** The months (YYYY-MM) that are always worked out. */
export const usualMonths = (now = new Date()): string[] =>
  Array.from({ length: 12 }, (_, at) =>
    addMonths(now.toISOString().slice(0, 7), at - 2),
  );
/** Others stay worked out for some days after somebody looked at them, as many as fit into one request. */
export const MAX_ASKED_MONTHS = 24;
