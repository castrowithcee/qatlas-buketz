import { fail } from "./errors";
import { MAX_ZONES } from "./limits";

/**
 * Calendar days, moments and time zones. Intl only tells the offset of a zone, everything else is
 * calculated here, so that browser and server agree.
 */

export class DateValue {
  constructor(
    /** Milliseconds since 1970 of the moment, for a day of its midnight in UTC. */
    readonly at: number,
    /** Whether it is a moment. */
    readonly time: boolean,
  ) {}
}

const SECOND = 1000;
const HOUR = 3600 * SECOND;
export const DAY_LENGTH = 24 * HOUR;
/** 0001-01-01 and the last day of 9999. */
const FIRST_DAY = -62_135_596_800_000;
const LAST_DAY = 253_402_214_400_000;

/** A moment stays away from the ends, so that no zone puts it before the year 1. */
export function dateValue(at: number, time: boolean): DateValue {
  const margin = time ? 3 * DAY_LENGTH : 0;
  if (!(at >= FIRST_DAY + margin && at <= LAST_DAY - margin)) {
    fail("date_range", "Das Datum liegt außerhalb der Jahre 1 bis 9999");
  }
  return new DateValue(time ? Math.round(at) : at, time);
}

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;
const MOMENT =
  /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-][01]\d:[0-5]\d)$/;

/** From YYYY-MM-DD or a moment as ISO 8601. Null when it is none. */
export function parseDate(text: string, time: boolean): DateValue | null {
  const parts = (time ? MOMENT : DAY).exec(text);
  if (!parts) return null;
  const [year, month, day] = parts.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const midnight = utc(year, month, day);
  // Browsers do not agree on what 30 February is.
  if (new Date(midnight).getUTCDate() !== day || month < 1 || month > 12) {
    return null;
  }
  if (!time) return dateValue(midnight, false);
  // Neither do they on more than milliseconds.
  return dateValue(Date.parse(text.replace(/(\.\d{3})\d+/, "$1")), true);
}

export const dateToString = ({ at, time }: DateValue) => {
  const iso = new Date(at).toISOString();
  return time ? iso : iso.slice(0, 10);
};

export type DateParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

/** What the clock of the zone shows, as if it were UTC. */
export const clockOf = ({ at, time }: DateValue, timeZone: string) =>
  time ? at + offsetAt(at, timeZone) : at;

export function partsOf(date: DateValue, timeZone: string): DateParts {
  const clock = new Date(clockOf(date, timeZone));
  return {
    year: clock.getUTCFullYear(),
    month: clock.getUTCMonth() + 1,
    day: clock.getUTCDate(),
    hour: clock.getUTCHours(),
    minute: clock.getUTCMinutes(),
    second: clock.getUTCSeconds(),
  };
}

/** The first moment of a day in the zone. A moment stays what it is. */
export const toMoment = (date: DateValue, timeZone: string) =>
  date.time ? date : momentAt(date.at, timeZone);

export const toDay = (date: DateValue, timeZone: string) =>
  date.time ? dateValue(startOfDay(clockOf(date, timeZone)), false) : date;

const startOfDay = (clock: number) =>
  Math.floor(clock / DAY_LENGTH) * DAY_LENGTH;

/**
 * The moment at which the clock shows this. A time that the clock skips moves on by the gap, of one
 * that it shows twice the first counts.
 */
export function momentAt(clock: number, timeZone: string): DateValue {
  // Also ends an infinite clock, which Intl refuses.
  dateValue(clock, true);
  const before = offsetAt(clock - DAY_LENGTH, timeZone);
  const after = offsetAt(clock + DAY_LENGTH, timeZone);
  const isRight = (offset: number) =>
    offsetAt(clock - offset, timeZone) === offset;
  return dateValue(
    clock - (!isRight(before) && isRight(after) ? after : before),
    true,
  );
}

const formatters = new Map<string, Intl.DateTimeFormat>();
/** More than one evaluation can use. */
const MAX_FORMATTERS = 2 * MAX_ZONES;

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    if (formatters.size >= MAX_FORMATTERS) {
      formatters.delete(formatters.keys().next().value!);
    }
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function isTimeZone(timeZone: string): boolean {
  // Not every browser knows offsets like +01:00 as zones.
  if (!/^[a-z]/i.test(timeZone)) return false;
  try {
    formatterOf(timeZone);
    return true;
  } catch {
    return false;
  }
}

function offsetAt(at: number, timeZone: string): number {
  if (timeZone === "UTC") return 0;
  const seconds = Math.floor(at / SECOND) * SECOND;
  const [month, day, year, hour, minute, second] = formatterOf(timeZone)
    .format(seconds)
    .split(/\D+/)
    .map(Number) as [number, number, number, number, number, number];
  return (
    utc(year, month, day) +
    hour * HOUR +
    minute * 60 * SECOND +
    second * SECOND -
    seconds
  );
}

/** Date.UTC takes the years up to 99 for those of the 20th century. */
export const utc = (year: number, month: number, day: number) =>
  new Date(0).setUTCFullYear(year, month - 1, day);

const UNITS = {
  millisecond: ["milliseconds millisecond ms", "Millisekunden Millisekunde"],
  second: ["seconds second s", "Sekunden Sekunde"],
  minute: ["minutes minute m", "Minuten Minute"],
  hour: ["hours hour h", "Stunden Stunde"],
  day: ["days day d", "Tage Tag Tagen"],
  week: ["weeks week w", "Wochen Woche"],
  month: ["months month M", "Monate Monat Monaten"],
  quarter: ["quarters quarter Q", "Quartale Quartal Quartalen"],
  year: ["years year y", "Jahre Jahr Jahren"],
} as const;
export type Unit = keyof typeof UNITS;

const LENGTHS: Partial<Record<Unit, number>> = {
  millisecond: 1,
  second: SECOND,
  minute: 60 * SECOND,
  hour: HOUR,
};
const MONTHS: Partial<Record<Unit, number>> = {
  month: 1,
  quarter: 3,
  year: 12,
};

// Exact names first: m is a minute and M a month.
const unitNames = new Map<string, Unit>();
for (const lower of [false, true]) {
  for (const [unit, names] of Object.entries(UNITS)) {
    for (const name of names.join(" ").split(" ")) {
      const key = lower ? name.toLowerCase() : name;
      if (!unitNames.has(key)) unitNames.set(key, unit as Unit);
    }
  }
}

export const UNIT_HINT =
  "Einheiten sind zum Beispiel „Tage“, „Wochen“, „Monate“, „Jahre“, „Stunden“ oder „Minuten“";

export const parseUnit = (text: string): Unit | null =>
  unitNames.get(text.trim()) ??
  unitNames.get(text.trim().toLowerCase()) ??
  null;

/** Whether it is shorter than a day, so that a day becomes a moment. */
export const isTimeUnit = (unit: Unit) => LENGTHS[unit] !== undefined;

/**
 * Days and longer units follow the calendar and keep the time on the clock, the last day of a month
 * stays within the month. Parts of a day only count for a moment, parts of a month never.
 */
export function addToDate(
  date: DateValue,
  amount: number,
  unit: Unit,
  timeZone: string,
): DateValue {
  const length = LENGTHS[unit];
  if (length) {
    return dateValue(toMoment(date, timeZone).at + amount * length, true);
  }
  const clock = clockOf(date, timeZone);
  const months = MONTHS[unit];
  let rest = 0;
  let moved: number;
  if (months) {
    moved = addMonths(clock, Math.trunc(amount) * months);
  } else {
    const days = amount * (unit === "week" ? 7 : 1);
    moved = clock + Math.trunc(days) * DAY_LENGTH;
    rest = (days % 1) * DAY_LENGTH;
  }
  if (!date.time) return dateValue(moved, false);
  // The same clock can mean two moments, and only one of them is where it started.
  if (moved === clock) return dateValue(date.at + rest, true);
  return dateValue(momentAt(moved, timeZone).at + rest, true);
}

function addMonths(clock: number, amount: number): number {
  const date = new Date(clock);
  const month = date.getUTCFullYear() * 12 + date.getUTCMonth() + amount;
  const year = Math.floor(month / 12);
  const last = new Date(utc(year, (month % 12) + 2, 0)).getUTCDate();
  return (
    utc(year, (month % 12) + 1, Math.min(date.getUTCDate(), last)) +
    (clock - startOfDay(clock))
  );
}

/** Whole units from one to the other, negative when the second is earlier. */
export function difference(
  from: DateValue,
  to: DateValue,
  unit: Unit,
  timeZone: string,
): number {
  const length = LENGTHS[unit];
  if (length) {
    const [start, end] =
      from.time === to.time
        ? [from, to]
        : [toMoment(from, timeZone), toMoment(to, timeZone)];
    return whole((end.at - start.at) / length);
  }
  const start = clockOf(from, timeZone);
  const end = clockOf(to, timeZone);
  const months = MONTHS[unit];
  if (!months) {
    return whole((end - start) / DAY_LENGTH / (unit === "week" ? 7 : 1));
  }
  const [a, b] = [new Date(start), new Date(end)];
  let count =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    b.getUTCMonth() -
    a.getUTCMonth();
  if (count > 0 && addMonths(start, count) > end) count--;
  if (count < 0 && addMonths(start, count) < end) count++;
  return whole(count / months);
}

/** Without a fraction and without -0. */
const whole = (value: number) => Math.trunc(value) || 0;
