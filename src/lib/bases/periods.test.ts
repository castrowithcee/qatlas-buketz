import { expect, it } from "vitest";
import { daysOf, periodOf, periodsBetween } from "./periods";

it.each([
  // Monday to Sunday, in the year that has its Thursday.
  ["2026-12-27", "2026-W52"],
  ["2026-12-28", "2026-W53"],
  ["2027-01-03", "2026-W53"],
  ["2027-01-04", "2027-W01"],
  ["2024-12-30", "2025-W01"],
  ["2021-01-03", "2020-W53"],
  ["0001-01-01", "0001-W01"],
  ["9999-12-31", "9999-W52"],
])("has %s in the week %s", (day, week) => {
  expect(periodOf(day, "week")).toBe(week);
  const [first, last] = daysOf(week, "week")!;
  expect(first <= day && day <= last).toBe(true);
});

it("knows the first and the last day of a period", () => {
  expect(daysOf("2026-W53", "week")).toEqual(["2026-12-28", "2027-01-03"]);
  expect(daysOf("2028-02", "month")).toEqual(["2028-02-01", "2028-02-29"]);
  expect(daysOf("9999-12", "month")).toEqual(["9999-12-01", "9999-12-31"]);
  expect(daysOf("2027", "year")).toEqual(["2027-01-01", "2027-12-31"]);
  expect(daysOf("2027-02-03", "day")).toEqual(["2027-02-03", "2027-02-03"]);
});

it.each([
  ["2027-W53", "week"], // that year has 52
  ["2027-W00", "week"],
  ["2027-01", "week"],
  ["2027-13", "month"],
  ["2027-01-15", "month"],
  ["2027-01", "year"],
  ["", "day"],
] as const)("finds no period in %j as a %s", (value, interval) => {
  expect(daysOf(value, interval)).toBeNull();
});

it("lists the periods between two, but not too many of them", () => {
  expect(periodsBetween("2026-W52", "2027-W01", "week", 9)).toEqual([
    "2026-W52",
    "2026-W53",
    "2027-W01",
  ]);
  expect(periodsBetween("2026-11", "2027-02", "month", 4)).toHaveLength(4);
  expect(periodsBetween("2026-11", "2027-02", "month", 3)).toBeNull();
  expect(periodsBetween("2027", "2027", "year", 1)).toEqual(["2027"]);
  expect(periodsBetween("9999-12-30", "9999-12-31", "day", 9)).toHaveLength(2);
  expect(periodsBetween("x", "y", "day", 9)).toBeNull();
});
