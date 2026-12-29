import { addDays, addMonths, monthOf } from "@/lib/tasks/calendar-days";
import { fromLocalTime, toLocalTime } from "@/lib/tasks/local-time";

/** When a token ends. Without server code, so client components can use it too. */

export const TOKEN_PERIODS = ["7d", "30d", "90d", "6m", "12m"] as const;
export type TokenPeriod = (typeof TOKEN_PERIODS)[number];

/** until: a day (YYYY-MM-DD), to its end in the time zone of the account. */
export type TokenExpiry = TokenPeriod | "never" | { until: string };

/** What a new token gets when nobody says otherwise. */
export const DEFAULT_TOKEN_EXPIRY: TokenExpiry = "90d";

const DAY_MS = 86_400_000;

const startOf = (date: string, timeZone: string) =>
  fromLocalTime({ date, time: "00:00" }, timeZone);

/** The last instant of the day, so that every clock there still shows it. Undefined for what is no day. */
function endOfDay(day: string, timeZone: string): Date | undefined {
  // Not the same for one that its month does not have.
  if (startOf(day, "UTC")?.slice(0, 10) !== day) return undefined;
  const next = startOf(addDays(day, 1), timeZone);
  return next === null ? undefined : new Date(Date.parse(next) - 1);
}

/** The same time of the clock on the same day of a later month, or on its last day. */
function inMonths(count: number, now: Date, timeZone: string): Date {
  const { date, time } = toLocalTime(now.toISOString(), timeZone);
  const month = addMonths(monthOf(date), count);
  const last = addDays(`${addMonths(month, 1)}-01`, -1);
  const same = `${month}-${date.slice(8)}`;
  return new Date(
    fromLocalTime({ date: same < last ? same : last, time }, timeZone)!,
  );
}

/** Null for a token without an end, undefined for a choice that does not exist or is over already. */
export function tokenEnd(
  expiry: TokenExpiry,
  timeZone: string,
  now = new Date(),
): Date | null | undefined {
  if (typeof expiry === "object") {
    const end = endOfDay(expiry.until, timeZone);
    return end && end > now ? end : undefined;
  }
  switch (expiry) {
    case "never":
      return null;
    case "7d":
    case "30d":
    case "90d":
      return new Date(now.getTime() + parseInt(expiry, 10) * DAY_MS);
    case "6m":
    case "12m":
      return inMonths(parseInt(expiry, 10), now, timeZone);
    default:
      // What a form sends is not checked before.
      expiry satisfies never;
      return undefined;
  }
}
