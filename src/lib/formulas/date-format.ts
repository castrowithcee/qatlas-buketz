import {
  dateValue,
  DAY_LENGTH,
  momentAt,
  partsOf,
  utc,
  type DateValue,
} from "./dates";

/** Dates as text in patterns like DD.MM.YYYY, read and written in German. */

const MONTH_NAMES = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];
const DAY_NAMES = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
];

const TOKENS =
  /\[[^\]]*\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A|WW|Q/g;

const two = (value: number) => String(value).padStart(2, "0");

/** Days since 1970 of a date of the calendar, whatever the zone. */
export const dayNumber = (year: number, month: number, day: number) =>
  utc(year, month, day) / DAY_LENGTH;

/** 0 is Sunday. */
export const weekdayOf = (day: number) => (((day + 4) % 7) + 7) % 7;

/** The week of ISO 8601, which starts on Monday and belongs to the year of its Thursday. */
export function isoWeek(day: number): number {
  const thursday = day - ((weekdayOf(day) + 6) % 7) + 3;
  const year = new Date(thursday * DAY_LENGTH).getUTCFullYear();
  return Math.floor((thursday - dayNumber(year, 1, 1)) / 7) + 1;
}

export function formatDate(
  date: DateValue,
  pattern: string,
  timeZone: string,
): string {
  const { year, month, day, hour, minute, second } = partsOf(date, timeZone);
  const number = dayNumber(year, month, day);
  const full = String(year).padStart(4, "0");
  const values: Record<string, string> = {
    YYYY: full,
    YY: full.slice(-2),
    MMMM: MONTH_NAMES[month - 1]!,
    MMM: MONTH_NAMES[month - 1]!.slice(0, 3),
    MM: two(month),
    M: String(month),
    DD: two(day),
    D: String(day),
    dddd: DAY_NAMES[weekdayOf(number)]!,
    ddd: DAY_NAMES[weekdayOf(number)]!.slice(0, 2),
    HH: two(hour),
    H: String(hour),
    hh: two(hour % 12 || 12),
    h: String(hour % 12 || 12),
    mm: two(minute),
    ss: two(second),
    A: hour < 12 ? "AM" : "PM",
    WW: two(isoWeek(number)),
    Q: String(Math.ceil(month / 3)),
  };
  return pattern.replace(TOKENS, (token) =>
    token.startsWith("[") ? token.slice(1, -1) : values[token]!,
  );
}

type Read = {
  year?: number;
  month?: number;
  day?: number;
  hour?: number;
  minute?: number;
  second?: number;
  /** Minutes ahead of UTC, when the text says so. */
  offset?: number;
};

/** The moment that these parts mean. Null when there is no such day or time. */
function momentOf(
  { year, month = 1, day = 1, hour = 0, minute = 0, second = 0, offset }: Read,
  timeZone: string,
): DateValue | null {
  if (year === undefined || year < 1) return null;
  const midnight = utc(year, month, day);
  const date = new Date(midnight);
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  if (hour > 23 || minute > 59 || second > 59) return null;
  const clock = midnight + ((hour * 60 + minute) * 60 + second) * 1000;
  return offset === undefined
    ? momentAt(clock, timeZone)
    : dateValue(clock - offset * 60_000, true);
}

const ISO =
  /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/;
const GERMAN =
  /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,? +(\d{1,2}):(\d\d)(?::(\d\d))?(?: Uhr)?)?$/;

const numbers = (found: (string | undefined)[]) =>
  found.map((part) => (part === undefined ? undefined : Number(part)));

function offsetOf(zone: string | undefined): number | undefined {
  if (zone === undefined) return undefined;
  if (zone === "Z") return 0;
  const minutes = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2));
  return zone.startsWith("-") ? -minutes : minutes;
}

function readDefault(text: string): Read | null {
  const iso = ISO.exec(text);
  if (iso) {
    const [year, month, day, hour, minute, second] = numbers(iso.slice(1, 7));
    const offset = offsetOf(iso[7]);
    return { year, month, day, hour, minute, second, offset };
  }
  const german = GERMAN.exec(text);
  if (!german) return null;
  const [day, month, year, hour, minute, second] = numbers(german.slice(1));
  return { year, month, day, hour, minute, second };
}

const PARTS: Record<string, [keyof Read, least: number, most: number]> = {
  YYYY: ["year", 4, 4],
  YY: ["year", 2, 2],
  MM: ["month", 2, 2],
  M: ["month", 1, 2],
  DD: ["day", 2, 2],
  D: ["day", 1, 2],
  HH: ["hour", 2, 2],
  H: ["hour", 1, 2],
  hh: ["hour", 2, 2],
  h: ["hour", 1, 2],
  mm: ["minute", 2, 2],
  ss: ["second", 2, 2],
};

/** Reads along the pattern, so that no pattern of a person becomes a regular expression. */
function readWith(text: string, pattern: string): Read | null {
  const read: Read = {};
  let at = 0;
  let afternoon: boolean | null = null;
  const tokens = pattern.match(new RegExp(`${TOKENS.source}|[^]`, "g")) ?? [];
  for (const token of tokens) {
    if (token === "A") {
      const half = text.slice(at, at + 2).toUpperCase();
      if (half !== "AM" && half !== "PM") return null;
      afternoon = half === "PM";
      at += 2;
    } else if (Object.hasOwn(PARTS, token)) {
      const [part, least, most] = PARTS[token]!;
      let end = at;
      while (end < at + most && text[end]! >= "0" && text[end]! <= "9") end++;
      if (end - at < least) return null;
      read[part] = Number(text.slice(at, end)) + (token === "YY" ? 2000 : 0);
      at = end;
    } else {
      const literal = token.startsWith("[") ? token.slice(1, -1) : token;
      // Names of months and days are written, not read.
      if (literal === token && /^(MMMM|MMM|dddd|ddd|WW|Q)$/.test(token)) {
        return null;
      }
      if (!text.startsWith(literal, at)) return null;
      at += literal.length;
    }
  }
  if (at !== text.length) return null;
  if (afternoon !== null) {
    read.hour = ((read.hour ?? 0) % 12) + (afternoon ? 12 : 0);
  }
  return read;
}

/** Without a pattern ISO 8601 and DD.MM.YYYY. A time without zone is that of the clock there. */
export function parseDateText(
  text: string,
  pattern: string | undefined,
  timeZone: string,
): DateValue | null {
  const trimmed = text.trim();
  if (trimmed.length > MAX_DATE_TEXT_LENGTH) return null;
  const read = pattern ? readWith(trimmed, pattern) : readDefault(trimmed);
  return read && momentOf(read, timeZone);
}

const MAX_DATE_TEXT_LENGTH = 200;
