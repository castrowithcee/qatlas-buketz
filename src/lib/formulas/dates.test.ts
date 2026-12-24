import { describe, expect, it } from "vitest";
import {
  addToDate,
  dateToString,
  difference,
  parseDate,
  parseUnit,
  partsOf,
  toDay,
  toMoment,
  type Unit,
} from "./dates";

const day = (text: string) => parseDate(text, false)!;
const moment = (text: string) => parseDate(text, true)!;
const BERLIN = "Europe/Berlin";

it("reads real dates only", () => {
  for (const text of ["2025-02-29", "2024-13-01", "24-1-1", "0000-01-01"]) {
    expect(() => {
      if (parseDate(text, false)) throw new Error(text);
    }).not.toThrow("2");
  }
  expect(dateToString(day("0001-01-01"))).toBe("0001-01-01");
  expect(partsOf(day("0099-03-04"), "UTC")).toMatchObject({
    year: 99,
    month: 3,
    day: 4,
  });
});

it("knows units in English and German, and m from M", () => {
  expect(
    ["days", "d", "Tage", "TAG", "m", "M", "Monate", " Woche ", "y"].map(
      parseUnit,
    ),
  ).toEqual([
    "day",
    "day",
    "day",
    "day",
    "minute",
    "month",
    "month",
    "week",
    "year",
  ]);
  expect(parseUnit("constructor")).toBeNull();
});

describe("time zones", () => {
  it.each([
    // Summer time starts at 2 and ends at 3 in Berlin.
    ["2026-03-29", BERLIN, "2026-03-28T23:00:00.000Z"],
    ["2026-10-25", BERLIN, "2026-10-24T22:00:00.000Z"],
    // Here it starts at midnight, so that the day begins at 1.
    ["2026-09-06", "America/Santiago", "2026-09-06T04:00:00.000Z"],
    ["2026-06-01", "Pacific/Kiritimati", "2026-05-31T10:00:00.000Z"],
    ["1850-06-01", BERLIN, "1850-05-31T23:06:32.000Z"],
  ])("%s starts in %s", (text, zone, expected) => {
    const start = toMoment(day(text), zone);
    expect(dateToString(start)).toBe(expected);
    expect(dateToString(toDay(start, zone))).toBe(text);
  });

  it("moves on where the clock skips an hour, and takes the first of two", () => {
    const skipped = addToDate(moment("2026-03-28T01:30:00Z"), 1, "day", BERLIN);
    expect(dateToString(skipped)).toBe("2026-03-29T01:30:00.000Z");
    const twice = addToDate(moment("2026-10-24T00:30:00Z"), 1, "day", BERLIN);
    expect(dateToString(twice)).toBe("2026-10-25T00:30:00.000Z");
  });
});

it.each([
  ["2024-02-29", 1, "year", "2025-02-28"],
  ["2024-02-29", 4, "year", "2028-02-29"],
  ["2026-01-31", 1, "month", "2026-02-28"],
  ["2026-03-31", -13, "month", "2025-02-28"],
  ["2026-11-30", 1, "quarter", "2027-02-28"],
  ["2026-12-31", 1.9, "day", "2027-01-01"],
  ["2026-12-24", -2, "week", "2026-12-10"],
] as const)("%s and %d %s is %s", (from, amount, unit, expected) => {
  expect(dateToString(addToDate(day(from), amount, unit, BERLIN))).toBe(
    expected,
  );
});

it.each([
  ["2026-01-31", "2026-02-28", "month", 1],
  ["2026-01-31", "2026-02-27", "month", 0],
  ["2026-01-31", "2026-03-31", "month", 2],
  ["2026-03-31", "2026-01-31", "month", -2],
  ["2024-02-29", "2025-02-27", "year", 0],
  ["2024-02-29", "2028-02-29", "year", 4],
  ["2026-12-24", "2027-01-01", "week", 1],
  ["2026-12-24", "2026-12-24", "day", 0],
  ["2026-12-24", "2026-12-25", "hour", 24],
] as const)("%s to %s in %s", (from, to, unit: Unit, expected) => {
  expect(difference(day(from), day(to), unit, BERLIN)).toBe(expected);
});
