import { fromLocalTime, toLocalTime } from "./local-time";
import type { TaskDate } from "./rules";

/**
 * Days (YYYY-MM-DD) and months (YYYY-MM) of a calendar. Which day an instant falls on depends on the
 * time zone of whoever looks at it, an all-day deadline is a date everywhere.
 */

const DAY_MS = 86_400_000;
const instantOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayAt = (instant: number) => new Date(instant).toISOString().slice(0, 10);

export const addDays = (day: string, count: number) =>
  dayAt(instantOf(day) + count * DAY_MS);

export function addMonths(month: string, count: number): string {
  const [year, number] = month.split("-").map(Number);
  return dayAt(Date.UTC(year!, number! - 1 + count, 1)).slice(0, 7);
}

export const monthOf = (day: string) => day.slice(0, 7);

/** The weeks from Monday to Sunday that the month touches: four to six of them. */
export function monthDays(month: string): string[] {
  const first = `${month}-01`;
  const weekday = (new Date(instantOf(first)).getUTCDay() + 6) % 7;
  const start = addDays(first, -weekday);
  const end = addDays(`${addMonths(month, 1)}-01`, -1);
  const length = (instantOf(end) - instantOf(start)) / DAY_MS + 1;
  return Array.from({ length: Math.ceil(length / 7) * 7 }, (_, at) =>
    addDays(start, at),
  );
}

export const todayIn = (timeZone: string, now = new Date()) =>
  toLocalTime(now.toISOString(), timeZone).date;

/** The day the deadline stands on for somebody in the time zone. */
export const dayOf = (deadline: TaskDate, timeZone: string) =>
  "date" in deadline ? deadline.date : toLocalTime(deadline.at, timeZone).date;

/** Whether the deadline is over for somebody in the time zone, an all-day one after its day. */
export const isOver = (
  deadline: TaskDate,
  timeZone: string,
  now = new Date(),
) =>
  "date" in deadline
    ? deadline.date < todayIn(timeZone, now)
    : Date.parse(deadline.at) < now.getTime();

/**
 * The deadline moved to the day as somebody in the time zone sees it, null without one. A time stays
 * what it is in the time zone of the deadline, so its date there can be the day before or after.
 */
export function deadlineOn(
  current: TaskDate | null,
  day: string | null,
  timeZone: string,
): TaskDate | null {
  if (day === null) return null;
  if (!current || "date" in current) return { date: day };
  const { at, timeZone: zone } = current;
  const own = toLocalTime(at, zone);
  const seen = toLocalTime(at, timeZone);
  const apart = (instantOf(own.date) - instantOf(seen.date)) / DAY_MS;
  // Clocks show minutes only.
  const seconds = Date.parse(at) % 60_000;
  const moved = (date: string, time: string, clock: string): TaskDate => ({
    at: new Date(
      Date.parse(fromLocalTime({ date, time }, clock)!) + seconds,
    ).toISOString(),
    timeZone: zone,
  });
  return (
    [apart, 0, -1, 1]
      .map((shift) => moved(addDays(day, shift), own.time, zone))
      .find((deadline) => dayOf(deadline, timeZone) === day) ??
    // A day that loses an hour can lack this time. The clock of whoever moves it then decides.
    moved(day, seen.time, timeZone)
  );
}
