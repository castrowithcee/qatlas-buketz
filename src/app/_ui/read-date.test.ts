import { afterEach, describe, expect, it, vi } from "vitest";
import {
  localToday,
  readDay,
  readMoment,
  readTime,
  shownDate,
  typedDate,
} from "./read-date";

const TODAY = "2026-12-29";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a typed day", () => {
  it.each([
    ["24.2.2027", "2027-02-24"],
    ["24.02.2027", "2027-02-24"],
    ["24. 2. 2027", "2027-02-24"],
    ["24.2.27", "2027-02-24"],
    [" 24.2 2027 ", "2027-02-24"],
    ["2027-02-24", "2027-02-24"],
    ["29.2.2028", "2028-02-29"],
    ["heute", "2026-12-29"],
    ["Morgen", "2026-12-30"],
    ["übermorgen", "2026-12-31"],
    ["gestern", "2026-12-28"],
    ["vorgestern", "2026-12-27"],
    ["+7", "2027-01-05"],
    ["+ 3", "2027-01-01"],
    ["-3", "2026-12-26"],
    ["−3", "2026-12-26"],
    ["+0", "2026-12-29"],
  ])("reads %j", (text, day) => {
    expect(readDay(text, TODAY)).toBe(day);
  });

  it.each([
    "",
    "31.2.",
    "31.2.2027",
    "29.2.2027",
    "2027-02-29",
    "0.1.2027",
    "1.13.2027",
    "24.2.0000",
    "24.2.202",
    "24.1226",
    "24",
    "7",
    "morgen früh",
    "constructor",
    "24.2.2027x",
  ])("does not take %j for one", (text) => {
    expect(readDay(text, TODAY)).toBeNull();
  });

  it("without a year is the next one like it, or the last one", () => {
    expect(readDay("29.12.", TODAY)).toBe("2026-12-29");
    expect(readDay("30.12", TODAY)).toBe("2026-12-30");
    expect(readDay("24.2.", TODAY)).toBe("2027-02-24");
    expect(readDay("24.2.", "2027-01-02")).toBe("2027-02-24");
    expect(readDay("29.2.", TODAY)).toBeNull();
    expect(readDay("29.2.", "2027-06-01")).toBe("2028-02-29");

    expect(readDay("29.12.", TODAY, true)).toBe("2026-12-29");
    expect(readDay("30.12.", TODAY, true)).toBe("2025-12-30");
    expect(readDay("24.2.", TODAY, true)).toBe("2026-02-24");
  });

  it.each([
    ["2026-03-28", "2026-03-29", "2026-03-30"],
    ["2026-10-24", "2026-10-25", "2026-10-26"],
  ])("goes on day by day while the clocks change", (day, next, later) => {
    expect(readDay("morgen", day)).toBe(next);
    expect(readDay("+1", next)).toBe(later);
    expect(readDay("gestern", later)).toBe(next);
  });
});

describe("today", () => {
  it.each([
    ["Pacific/Auckland", "2026-12-30"],
    ["Europe/Berlin", "2026-12-30"],
    ["America/Los_Angeles", "2026-12-29"],
  ])("is the day where the browser is, %s", (zone, day) => {
    vi.stubEnv("TZ", zone);
    expect(localToday(new Date("2026-12-29T23:30:00Z"))).toBe(day);
  });

  it("is right at both ends of the day on which the clocks change", () => {
    vi.stubEnv("TZ", "Europe/Berlin");
    expect(localToday(new Date("2026-03-28T23:00:00Z"))).toBe("2026-03-29");
    expect(localToday(new Date("2026-03-29T21:59:00Z"))).toBe("2026-03-29");
    expect(localToday(new Date("2026-10-24T22:00:00Z"))).toBe("2026-10-25");
    expect(localToday(new Date("2026-10-25T22:59:00Z"))).toBe("2026-10-25");
  });
});

describe("a typed time", () => {
  it.each([
    ["17:30", "17:30"],
    ["17.30", "17:30"],
    ["17,30", "17:30"],
    ["1730", "17:30"],
    ["930", "09:30"],
    ["9", "09:00"],
    ["9 Uhr", "09:00"],
    ["00:00", "00:00"],
  ])("reads %j", (text, time) => {
    expect(readTime(text)).toBe(time);
  });

  it.each(["", "24:00", "17:60", "17:3", "99", "abends"])(
    "does not take %j for one",
    (text) => {
      expect(readTime(text)).toBeNull();
    },
  );

  it.each([
    ["24.2. 17:30", "2027-02-24T17:30"],
    ["24.2.2027 9 Uhr", "2027-02-24T09:00"],
    ["24. 2. 2027, 17:30", "2027-02-24T17:30"],
    ["morgen 9:05", "2026-12-30T09:05"],
    ["2027-02-24T17:30", "2027-02-24T17:30"],
    ["morgen", "2026-12-30T00:00"],
    ["31.2. 17:30", null],
    ["24.2. 25:00", null],
    ["17:30", null],
  ])("reads the day and the time of %j", (text, moment) => {
    expect(readMoment(text, TODAY)).toBe(moment);
  });
});

it("shows a day as it is, wherever the browser is", () => {
  for (const zone of ["Pacific/Auckland", "America/Los_Angeles"]) {
    vi.stubEnv("TZ", zone);
    expect(shownDate("2027-02-24")).toBe("Mi., 24. Feb. 2027");
    expect(shownDate("2026-03-29T17:30")).toBe("So., 29. März 2026, 17:30");
  }
  expect(typedDate("2027-02-24")).toBe("24.2.2027");
  expect(typedDate("2027-02-24T07:30")).toBe("24.2.2027 07:30");
  expect(readMoment(typedDate("2027-02-24T07:30"), TODAY)).toBe(
    "2027-02-24T07:30",
  );
});
