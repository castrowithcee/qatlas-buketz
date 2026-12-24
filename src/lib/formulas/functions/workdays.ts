import { DAY_LENGTH, dateValue, toDay, type DateValue } from "../dates";
import { parseDateText, weekdayOf } from "../date-format";
import { fail } from "../errors";
import { TEXT_PER_STEP } from "../limits";
import { DAY, itemType, NUMBER } from "../types";
import { decimal, type Value } from "../values";
import { anyMoment } from "./date-common";
import { date, define, integer, list, optional, type Param } from "./define";

/** Monday to Friday, counted by weeks so that no span is walked day by day. */

/** 1970-01-05 was a Monday. */
const MONDAY = 4;

/** Working days up to and including this day, counted from a fixed one. */
function countUpTo(day: number): number {
  const week = Math.floor((day - MONDAY) / 7);
  return week * 5 + Math.min(day - MONDAY - week * 7 + 1, 5);
}

function dayOfCount(count: number): number {
  const week = Math.floor((count - 1) / 5);
  return MONDAY + week * 7 + (count - 1 - week * 5);
}

const isWorkday = (day: number) => weekdayOf(day) % 6 !== 0;

/** Dates or a text like "2026-12-25, 2026-12-26", as days since 1970 and sorted. */
const holidays: Param<(timeZone: string) => number[]> = {
  needs: "Daten oder ein Text mit Daten",
  accepts: (type) =>
    ["date", "text", "blank", "unknown"].includes(itemType(type).kind),
  read(value: Value, run, type) {
    const items = list.read(value, run, type);
    return (timeZone) => {
      run.spend(items.length);
      const days = new Set<number>();
      const add = (found: DateValue, timeZone: string) => {
        const day = toDay(found, timeZone).at / DAY_LENGTH;
        if (isWorkday(day)) days.add(day);
      };
      for (const item of items) {
        if (typeof item !== "string") {
          add(item as DateValue, timeZone);
          continue;
        }
        run.spend(item.length / TEXT_PER_STEP);
        for (const written of item.split(/[,;]/)) {
          if (written.trim() === "") continue;
          run.spend(1);
          // A written holiday is the same day in every zone.
          add(
            parseDateText(written, undefined, "UTC") ??
              fail("invalid_value", "Ein Feiertag ist kein gültiges Datum"),
            "UTC",
          );
        }
      }
      run.spend(days.size);
      return [...days].sort((a, b) => a - b);
    };
  },
};

/** More days than the calendar has end outside of it anyway. */
const MOST_DAYS = 4_000_000;

function addWorkdays(start: number, amount: number, free: number[]): number {
  if (amount === 0) return start;
  if (amount > 0) {
    let count = countUpTo(start) + amount;
    for (const day of free) {
      if (day > start && countUpTo(day) <= count) count++;
    }
    return dayOfCount(count);
  }
  let count = countUpTo(start - 1) + amount + 1;
  for (let index = free.length - 1; index >= 0; index--) {
    const day = free[index]!;
    if (day < start && countUpTo(day) >= count) count--;
  }
  return dayOfCount(count);
}

export const workdayFunctions = [
  define({
    name: "WORKDAY",
    group: "Datum",
    syntax: "WORKDAY(datum, tage, feiertage)",
    description:
      "Das Datum so viele Arbeitstage später oder früher, ohne Wochenenden und Feiertage.",
    examples: [['WORKDAY(TODAY(), 3, "2026-12-25")', "30.12.2026"]],
    keywords: ["arbeitstag", "werktag", "frist"],
    params: [date, integer, optional(holidays)],
    result: DAY,
    usesTimeZone: anyMoment,
    run({ timeZone }, from, amount, free) {
      const start = toDay(from, timeZone).at / DAY_LENGTH;
      const bounded = Math.max(-MOST_DAYS, Math.min(MOST_DAYS, amount));
      const day = addWorkdays(start, bounded, free?.(timeZone) ?? []);
      return dateValue(day * DAY_LENGTH, false);
    },
  }),
  define({
    name: "WORKDAY_DIFF",
    group: "Datum",
    syntax: "WORKDAY_DIFF(von, bis, feiertage)",
    description:
      "Zählt die Arbeitstage vom ersten bis zum zweiten Datum, beide eingeschlossen.",
    examples: [
      ['WORKDAY_DIFF(TODAY(), DATE(2026, 12, 31), "2026-12-25")', "5"],
    ],
    keywords: ["nettoarbeitstage", "arbeitstage", "werktage"],
    params: [date, date, optional(holidays)],
    result: NUMBER,
    usesTimeZone: anyMoment,
    run({ timeZone }, from, to, free) {
      const [a, b] = [from, to].map(
        (value) => toDay(value, timeZone).at / DAY_LENGTH,
      ) as [number, number];
      const [first, last] = a <= b ? [a, b] : [b, a];
      let count = countUpTo(last) - countUpTo(first - 1);
      for (const day of free?.(timeZone) ?? []) {
        if (day >= first && day <= last) count--;
      }
      return decimal(a <= b ? count : -count);
    },
  }),
];
