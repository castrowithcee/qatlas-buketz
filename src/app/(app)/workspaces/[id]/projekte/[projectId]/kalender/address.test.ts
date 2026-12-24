import { describe, expect, it } from "vitest";
import { dayParams, isDay, longDay, monthName, readShown } from "./address";

// 00:30 on the first of January in Berlin.
const now = new Date("2026-12-31T23:30:00Z");
const read = (query: string, zone = "Europe/Berlin") => {
  const { params, ...shown } = readShown(new URLSearchParams(query), zone, now);
  return { ...shown, params: params.toString() };
};

describe("the shown part of the calendar", () => {
  it("is today for the account without parameters", () => {
    expect(read("")).toEqual({
      month: "2027-01",
      day: "2027-01-01",
      today: "2027-01-01",
      params: "",
    });
    expect(read("", "America/New_York")).toMatchObject({
      month: "2026-12",
      day: "2026-12-31",
    });
  });

  it("begins with the first day of another month", () => {
    expect(read("monat=2027-03")).toMatchObject({
      month: "2027-03",
      day: "2027-03-01",
      params: "monat=2027-03",
    });
  });

  it("takes a day alone or in the month beside it", () => {
    expect(read("tag=2027-03-14")).toMatchObject({
      month: "2027-03",
      day: "2027-03-14",
    });
    expect(read(dayParams("2027-03-14").toString())).toMatchObject({
      day: "2027-03-14",
      params: "monat=2027-03&tag=2027-03-14",
    });
    expect(read("monat=2027-04&tag=2027-03-14")).toMatchObject({
      month: "2027-04",
      day: "2027-04-01",
      params: "monat=2027-04",
    });
  });

  it("ignores what is no month or day", () => {
    for (const wrong of [
      "monat=2027-13",
      "monat=9999-12",
      "monat=0001-01",
      "monat=x&tag=2027-02-30",
      "tag=2027-1-1",
      "monat=&tag=",
    ]) {
      expect(read(wrong), wrong).toEqual(read(""));
    }
    expect(isDay("2028-02-29")).toBe(true);
    expect(isDay("2027-02-29")).toBe(false);
  });

  it("is named in German", () => {
    expect(longDay("2026-12-24")).toBe("Donnerstag, 24. Dezember");
    expect(monthName("2027-03-01")).toBe("März 2027");
  });
});
