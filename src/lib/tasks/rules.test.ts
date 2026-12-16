import { describe, expect, it } from "vitest";
import {
  DESCRIPTION_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  isDescription,
  normalizeTaskDate,
  normalizeTitle,
} from "./rules";

describe("task rules", () => {
  it("keeps a title in one line and within its length", () => {
    expect(normalizeTitle("  Ein \n Titel ")).toBe("Ein Titel");
    expect(normalizeTitle("x".repeat(TITLE_MAX_LENGTH))).not.toBeNull();
    for (const bad of [
      " \n",
      "x".repeat(TITLE_MAX_LENGTH + 1),
      "a\0b",
      "\ud800",
    ])
      expect(normalizeTitle(bad)).toBeNull();
  });

  it("limits the description and refuses what the database cannot store", () => {
    expect(isDescription("")).toBe(true);
    expect(isDescription("x".repeat(DESCRIPTION_MAX_LENGTH + 1))).toBe(false);
    expect(isDescription("a\0b")).toBe(false);
  });

  it("tells a calendar date from an instant with a time zone", () => {
    expect(normalizeTaskDate({ date: "2028-02-29" })).toEqual({
      date: "2028-02-29",
    });
    expect(
      normalizeTaskDate({
        at: "2026-12-24T18:00:00+01:00",
        timeZone: "Europe/Berlin",
      }),
    ).toEqual({ at: "2026-12-24T17:00:00.000Z", timeZone: "Europe/Berlin" });
  });

  it.each([
    { date: "2026-02-29" },
    { date: "0000-01-01" },
    { date: "2026-1-1" },
    { at: "2026-12-24T18:00:00", timeZone: "Europe/Berlin" },
    { at: "2026-12-24", timeZone: "Europe/Berlin" },
    { at: "9999-12-31T23:30:00-01:00", timeZone: "UTC" },
    { at: "2026-12-24T18:00:00Z", timeZone: "+01:00" },
    { at: "2026-12-24T18:00:00Z", timeZone: "Europe/Nowhere" },
  ])("refuses %j", (date) => {
    expect(normalizeTaskDate(date as never)).toBeNull();
  });
});
