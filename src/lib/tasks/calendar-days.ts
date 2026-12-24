import { fromLocalTime, toLocalTime } from "./local-time";
import type { TaskDate } from "./rules";

/**
 * Days (YYYY-MM-DD) and months (YYYY-MM) of a calendar. To count with, a day is a number from
 * 1970-01-01 on. Which day an instant falls on depends on the time zone of whoever looks at it, a
 * date without a time is the same day everywhere.
 */

const DAY_MS = 86_400_000;
export const dayNumber = (day: string) =>
  Date.parse(`${day}T00:00:00Z`) / DAY_MS;
export const dateOfDay = (number: number) =>
  new Date(number * DAY_MS).toISOString().slice(0, 10);
/** 0 for Monday: day 0 was a Thursday. */
export const weekday = (number: number) => (((number + 3) % 7) + 7) % 7;

export const addDays = (day: string, count: number) =>
  dateOfDay(dayNumber(day) + count);

export function addMonths(month: string, count: number): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, number! - 1 + count, 1))
    .toISOString()
    .slice(0, 7);
}

export const monthOf = (day: string) => day.slice(0, 7);

/** The weeks from Monday to Sunday that the month touches: four to six of them. */
export function monthDays(month: string): string[] {
  const first = dayNumber(`${month}-01`);
  const start = first - weekday(first);
  const length = dayNumber(`${addMonths(month, 1)}-01`) - start;
  return Array.from({ length: Math.ceil(length / 7) * 7 }, (_, at) =>
    dateOfDay(start + at),
  );
}

export const todayIn = (timeZone: string, now = new Date()) =>
  toLocalTime(now.toISOString(), timeZone).date;

/** The day a planned date or deadline stands on for somebody in the time zone. */
export const dayOf = (value: TaskDate, timeZone: string) =>
  "date" in value ? value.date : toLocalTime(value.at, timeZone).date;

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
 * The value on another day, as somebody in the time zone sees it. A time stays what the clock shows
 * in its own zone, so its date there can be the day before or after.
 */
export function moveToDay(
  value: TaskDate,
  day: number,
  timeZone: string,
): TaskDate {
  const date = dateOfDay(day);
  if ("date" in value) return { date };
  const shown = toLocalTime(value.at, timeZone);
  if (shown.date === date) return value;
  const instant = new Date(value.at);
  const rest = instant.getUTCSeconds() * 1000 + instant.getUTCMilliseconds();
  const at = (minute: string | null) =>
    new Date(Date.parse(minute!) + rest).toISOString();
  const own = toLocalTime(value.at, value.timeZone);
  const ownDay = dayNumber(own.date) + day - dayNumber(shown.date);
  // Zones change their clocks on different days, which can shift the day the account sees by one.
  for (const shift of [0, 1, -1]) {
    const minute = fromLocalTime(
      { date: dateOfDay(ownDay + shift), time: own.time },
      value.timeZone,
    );
    if (minute && toLocalTime(minute, timeZone).date === date) {
      return { at: at(minute), timeZone: value.timeZone };
    }
  }
  // Such a change can leave no such time on the day at all: then what the account reads stays.
  const minute = fromLocalTime({ date, time: shown.time }, timeZone);
  return { at: at(minute), timeZone: value.timeZone };
}

/** The deadline on the day, null without one. */
export const deadlineOn = (
  current: TaskDate | null,
  day: string | null,
  timeZone: string,
): TaskDate | null =>
  day === null
    ? null
    : current
      ? moveToDay(current, dayNumber(day), timeZone)
      : { date: day };
