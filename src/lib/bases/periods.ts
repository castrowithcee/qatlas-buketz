import type { BaseInterval } from "./rules";

/**
 * Periods as groups of entries tell them: YYYY-MM-DD, YYYY-Www for the week of ISO 8601, which begins on Monday,
 * YYYY-MM or YYYY. The database forms the same ones in app.base_group_sql.
 */

const DAY = 86_400_000;
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
/** From Monday, which is 0. */
const weekday = (time: number) => (new Date(time).getUTCDay() + 6) % 7;

function weekOf(day: string): string {
  const time = at(day);
  // A week belongs to the year that its Thursday is in.
  const thursday = time + (3 - weekday(time)) * DAY;
  const year = dayOf(thursday).slice(0, 4);
  const week = 1 + Math.floor((thursday - at(`${year}-01-01`)) / (7 * DAY));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** The period that a calendar date is in. */
export const periodOf = (day: string, interval: BaseInterval): string =>
  interval === "week"
    ? weekOf(day)
    : day.slice(0, { day: 10, month: 7, year: 4 }[interval]);

/** The first and the last day of a period, null for what is none. */
export function daysOf(
  value: string,
  interval: BaseInterval,
): [first: string, last: string] | null {
  let first = value;
  let last = value;
  if (interval === "week") {
    const [, year, week] = /^(\d{4})-W(\d{2})$/.exec(value) ?? [];
    if (!year || year === "0000") return null;
    // The fourth of January is always in the first week.
    const start = at(`${year}-01-04`);
    const monday = start - weekday(start) * DAY + (Number(week) - 1) * 7 * DAY;
    first = dayOf(monday);
    // Beyond the last date there is.
    last = dayOf(Math.min(monday + 6 * DAY, at("9999-12-31")));
  } else if (interval === "month") {
    first = `${value}-01`;
    const next = new Date(at(first));
    if (Number.isNaN(next.getTime())) return null;
    next.setUTCMonth(next.getUTCMonth() + 1);
    last = dayOf(Math.min(next.getTime() - DAY, at("9999-12-31")));
  } else if (interval === "year") {
    first = `${value}-01-01`;
    last = `${value}-12-31`;
  }
  return !Number.isNaN(at(first)) && periodOf(first, interval) === value
    ? [first, last]
    : null;
}

/** All periods from the first to the last one, null where that would be more than `most`. */
export function periodsBetween(
  first: string,
  last: string,
  interval: BaseInterval,
  most: number,
): string[] | null {
  const periods = [first];
  while (periods.at(-1) !== last) {
    const days = daysOf(periods.at(-1)!, interval);
    if (!days || periods.length >= most) return null;
    periods.push(periodOf(dayOf(at(days[1]) + DAY), interval));
  }
  return periods;
}
