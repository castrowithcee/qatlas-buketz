import { dateTimeFormat } from "@/i18n/formats";
import { SOURCE_LOCALE } from "@/i18n/locales";
import { addDays, dateOfDay, dayNumber } from "@/lib/tasks/calendar-days";

/** What people type for a day or a time. A day is YYYY-MM-DD here, without a time zone, and a time HH:MM. */

const WORDS = new Map([
  ["vorgestern", -2],
  ["gestern", -1],
  ["heute", 0],
  ["morgen", 1],
  ["übermorgen", 2],
  ["uebermorgen", 2],
]);

const two = (number: number) => String(number).padStart(2, "0");
const isoDay = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;

/** The day where the browser is. */
export const localToday = (now = new Date()) =>
  isoDay(now.getFullYear(), now.getMonth() + 1, now.getDate());

/** Null for one that no calendar has, such as the 31st of February. */
function existing(year: number, month: number, day: number): string | null {
  const text = isoDay(year, month, day);
  const number = dayNumber(text);
  return year > 0 && !Number.isNaN(number) && dateOfDay(number) === text
    ? text
    : null;
}

/**
 * Null when it is no day. One without a year is the next one from today on, or with `isPast` the last one up to today.
 */
export function readDay(
  typed: string,
  today: string,
  isPast = false,
): string | null {
  const text = typed.trim().toLowerCase().replace(/\s+/g, " ");
  const count = WORDS.get(text);
  if (count !== undefined) return addDays(today, count);
  const [, sign, days] = /^([+\-−–]) ?(\d{1,4})$/.exec(text) ?? [];
  if (days) return addDays(today, sign === "+" ? +days : -days);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return existing(+iso[1]!, +iso[2]!, +iso[3]!);
  const [, day, month, year] =
    /^(\d{1,2})\. ?(\d{1,2})(?:(?:\. ?| )(\d{4}|\d{2}))?\.?$/.exec(text) ?? [];
  if (!day || !month) return null;
  if (year) {
    return existing(year.length === 2 ? 2000 + +year : +year, +month, +day);
  }
  const now = +today.slice(0, 4);
  for (const one of [now, isPast ? now - 1 : now + 1]) {
    const found = existing(one, +month, +day);
    if (found && (isPast ? found <= today : found >= today)) return found;
  }
  return null;
}

/** Null when it is no time. Also without a sign between hours and minutes, which some keyboards of phones lack. */
export function readTime(typed: string): string | null {
  const [, hour, minute = "0"] =
    /^(\d{1,2})(?:[:.,]?(\d{2}))?(?: ?uhr)?$/i.exec(typed.trim()) ?? [];
  return hour && +hour < 24 && +minute < 60
    ? `${two(+hour)}:${two(+minute)}`
    : null;
}

/** A day with a time as YYYY-MM-DDTHH:MM. Without a time it is the beginning of the day. */
export function readMoment(
  typed: string,
  today: string,
  isPast = false,
): string | null {
  const day = readDay(typed, today, isPast);
  if (day) return `${day}T00:00`;
  const [, first, second] =
    /^(.+?)(?:,? +|T)(\d[\d:.,]*(?: ?uhr)?)$/i.exec(typed.trim()) ?? [];
  if (!first || !second) return null;
  const date = readDay(first, today, isPast);
  const time = readTime(second);
  return date && time && `${date}T${time}`;
}

/** "24.2.2027", with a time "24.2.2027 17:30": as somebody would type it. */
export function typedDate(value: string): string {
  if (!value) return "";
  const [day, time] = value.split("T");
  const [year, month, date] = day!.split("-");
  return `${+date!}.${+month!}.${year}${time ? ` ${time}` : ""}`;
}

const format = dateTimeFormat(SOURCE_LOCALE, {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "Mi., 24. Feb. 2027", with a time ", 17:30" behind it. */
export function shownDate(value: string): string {
  const [day, time] = value.split("T");
  const text = format.format(new Date(`${day}T00:00:00Z`));
  return time ? `${text}, ${time}` : text;
}
