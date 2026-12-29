import { describe, expect, it } from "vitest";
import { tokenEnd, type TokenExpiry } from "./expiry";

const BERLIN = "Europe/Berlin";
const end = (expiry: TokenExpiry, now: string, timeZone = BERLIN) => {
  const at = tokenEnd(expiry, timeZone, new Date(now));
  return at && at.toISOString();
};

describe("a period", () => {
  it("in days is as long everywhere, also over a change of the clock", () => {
    for (const timeZone of [BERLIN, "Pacific/Auckland"]) {
      for (const [period, stands] of [
        ["7d", "2027-03-31T10:20:30.000Z"],
        ["30d", "2027-04-23T10:20:30.000Z"],
        ["90d", "2027-06-22T10:20:30.000Z"],
      ] as const) {
        expect(end(period, "2027-03-24T10:20:30Z", timeZone)).toBe(stands);
      }
    }
  });

  it("in months keeps the day and the time that the clock shows", () => {
    // From summer to winter and back.
    expect(end("6m", "2026-07-15T08:30:00Z")).toBe("2027-01-15T09:30:00.000Z");
    expect(end("12m", "2026-07-15T08:30:00Z")).toBe("2027-07-15T08:30:00.000Z");
    // There it is the 1st already.
    expect(end("6m", "2026-12-31T23:30:00Z")).toBe("2027-06-30T22:30:00.000Z");
  });

  it("in months ends on the last day of a shorter month", () => {
    expect(end("6m", "2026-08-31T12:00:00Z", "UTC")).toBe(
      "2027-02-28T12:00:00.000Z",
    );
    expect(end("12m", "2028-02-29T12:00:00Z", "UTC")).toBe(
      "2029-02-28T12:00:00.000Z",
    );
  });
});

describe("a day", () => {
  const until = (day: string, timeZone?: string) =>
    end({ until: day }, "2026-12-29T15:00:00Z", timeZone);

  it("lasts to its end in the time zone", () => {
    expect(until("2027-01-31")).toBe("2027-01-31T22:59:59.999Z");
    expect(until("2027-07-31")).toBe("2027-07-31T21:59:59.999Z");
    expect(until("2027-01-31", "America/Los_Angeles")).toBe(
      "2027-02-01T07:59:59.999Z",
    );
    // The days on which the clock changes have 23 and 25 hours.
    expect(until("2027-03-28")).toBe("2027-03-28T21:59:59.999Z");
    expect(until("2027-10-31")).toBe("2027-10-31T22:59:59.999Z");
    // The next day begins at one o'clock there.
    expect(until("2027-04-29", "Africa/Cairo")).toBe(
      "2027-04-29T21:59:59.999Z",
    );
  });

  it("may be today, wherever that is, but not before", () => {
    expect(until("2026-12-29")).toBe("2026-12-29T22:59:59.999Z");
    expect(until("2026-12-28")).toBeUndefined();
    expect(until("2026-12-29", "Pacific/Auckland")).toBeUndefined();
    expect(until("2026-12-30", "Pacific/Auckland")).toBe(
      "2026-12-30T10:59:59.999Z",
    );
  });

  it("has to exist", () => {
    for (const day of ["", "morgen", "2027-02-29", "2027-13-01", "31.01.2027"])
      expect(until(day), day).toBeUndefined();
  });
});

it("never ends only when that is chosen", () => {
  expect(end("never", "2026-12-29T15:00:00Z")).toBeNull();
  for (const wrong of ["", "3d", undefined]) {
    expect(tokenEnd(wrong as TokenExpiry, BERLIN)).toBeUndefined();
  }
});
