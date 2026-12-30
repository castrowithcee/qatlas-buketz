import { fromLocalTime, toLocalTime } from "@/lib/tasks/local-time";

/** Without server code, so client components can use it too. */

export type QuietHours = {
  enabled: boolean;
  /** On which days they begin, 1 for Monday to 7 for Sunday, at least one. */
  days: number[];
  /** HH:MM in the time zone of the account. */
  from: string;
  /** The same. Not later than from: on the next day, so with the same time they last until then. */
  until: string;
};

/** What counts before the account has chosen anything. */
export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: false,
  days: [1, 2, 3, 4, 5, 6, 7],
  from: "22:00",
  until: "07:00",
};

const dayAfter = (date: string, days = 1) => {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
};
const weekday = (date: string) =>
  new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/**
 * When the quiet hours end that hold at this moment, null when none do. A time that a change of the clock skips moves
 * behind the gap, one that occurs twice means the first.
 */
export function quietUntil(
  { enabled, days, from, until }: QuietHours,
  timeZone: string,
  now: Date,
): Date | null {
  if (!enabled) return null;
  const today = toLocalTime(now.toISOString(), timeZone).date;
  const ends = [dayAfter(today, -1), today]
    .filter((date) => days.includes(weekday(date)))
    .flatMap((date) => {
      const start = fromLocalTime({ date, time: from }, timeZone);
      const end = fromLocalTime(
        { date: until > from ? date : dayAfter(date), time: until },
        timeZone,
      );
      return start && end && new Date(start) <= now && now < new Date(end)
        ? [Date.parse(end)]
        : [];
    });
  return ends.length > 0 ? new Date(Math.max(...ends)) : null;
}

/** From when something is as good as new that came at `at`: the end of the quiet hours it came in, once they are over. */
export function afterQuiet(
  quiet: QuietHours,
  timeZone: string,
  at: Date,
  now: Date,
): Date {
  const end = quietUntil(quiet, timeZone, at);
  // One window may follow the other.
  return end && end <= now ? afterQuiet(quiet, timeZone, end, now) : at;
}
