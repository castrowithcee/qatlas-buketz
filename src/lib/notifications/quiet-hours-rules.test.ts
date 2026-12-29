import { describe, expect, it } from "vitest";
import {
  afterQuiet,
  DEFAULT_QUIET_HOURS,
  quietUntil,
  type QuietHours,
} from "./quiet-hours-rules";

const BERLIN = "Europe/Berlin";
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const night: QuietHours = {
  enabled: true,
  days: EVERY_DAY,
  from: "22:00",
  until: "07:00",
};
const until = (quiet: QuietHours, at: string, timeZone = BERLIN) =>
  quietUntil(quiet, timeZone, new Date(at))?.toISOString() ?? null;

describe("quiet hours", () => {
  it("are off until somebody turns them on", () => {
    expect(until(DEFAULT_QUIET_HOURS, "2026-01-14T23:00:00Z")).toBeNull();
    expect(
      until({ ...DEFAULT_QUIET_HOURS, enabled: true }, "2026-01-14T23:00:00Z"),
    ).toBe("2026-01-15T06:00:00.000Z");
  });

  it("begin and end on the minute, in the zone of the account", () => {
    // Berlin is an hour ahead of UTC in winter.
    expect(until(night, "2026-01-14T20:59:59Z")).toBeNull();
    expect(until(night, "2026-01-14T21:00:00Z")).toBe(
      "2026-01-15T06:00:00.000Z",
    );
    expect(until(night, "2026-01-15T05:59:59Z")).toBe(
      "2026-01-15T06:00:00.000Z",
    );
    expect(until(night, "2026-01-15T06:00:00Z")).toBeNull();
    expect(until(night, "2026-01-14T21:00:00Z", "America/New_York")).toBeNull();
    expect(until(night, "2026-01-15T03:00:00Z", "America/New_York")).toBe(
      "2026-01-15T12:00:00.000Z",
    );
  });

  it("belong to the day on which they begin", () => {
    // 2026-01-16 is a Friday.
    const friday = { ...night, days: [5] };
    expect(until(friday, "2026-01-16T03:00:00Z")).toBeNull();
    expect(until(friday, "2026-01-16T22:00:00Z")).toBe(
      "2026-01-17T06:00:00.000Z",
    );
    expect(until(friday, "2026-01-17T03:00:00Z")).toBe(
      "2026-01-17T06:00:00.000Z",
    );
    expect(until(friday, "2026-01-17T22:00:00Z")).toBeNull();
    const noon = { ...friday, from: "12:00", until: "13:30" };
    expect(until(noon, "2026-01-16T11:15:00Z")).toBe(
      "2026-01-16T12:30:00.000Z",
    );
    expect(until(noon, "2026-01-17T11:15:00Z")).toBeNull();
  });

  it("follow the clock when it changes", () => {
    // An hour less on 2026-03-29, one more on 2026-10-25. Both nights end at seven.
    expect(until(night, "2026-03-28T21:00:00Z")).toBe(
      "2026-03-29T05:00:00.000Z",
    );
    expect(until(night, "2026-03-29T04:59:59Z")).toBe(
      "2026-03-29T05:00:00.000Z",
    );
    expect(until(night, "2026-03-29T05:00:00Z")).toBeNull();
    expect(until(night, "2026-10-24T20:00:00Z")).toBe(
      "2026-10-25T06:00:00.000Z",
    );
    expect(until(night, "2026-10-25T05:59:59Z")).toBe(
      "2026-10-25T06:00:00.000Z",
    );
    // Half past two is skipped once, and there twice the other time: the first counts.
    const early = { ...night, until: "02:30" };
    expect(until(early, "2026-03-29T00:59:00Z")).toBe(
      "2026-03-29T01:30:00.000Z",
    );
    expect(until(early, "2026-10-25T00:29:00Z")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(until(early, "2026-10-25T01:15:00Z")).toBeNull();
  });

  it("last a whole day with the same time twice", () => {
    const weekend = {
      ...{ enabled: true, days: [6, 7] },
      ...{ from: "00:00", until: "00:00" },
    };
    expect(until(weekend, "2026-01-16T22:59:00Z")).toBeNull();
    expect(until(weekend, "2026-01-16T23:00:00Z")).toBe(
      "2026-01-17T23:00:00.000Z",
    );
    expect(until(weekend, "2026-01-17T23:00:00Z")).toBe(
      "2026-01-18T23:00:00.000Z",
    );
    expect(until(weekend, "2026-01-18T23:00:00Z")).toBeNull();
    // What came on Saturday is as good as new on Monday.
    const since = (at: string, now: string) =>
      afterQuiet(weekend, BERLIN, new Date(at), new Date(now)).toISOString();
    expect(since("2026-01-17T09:00:00Z", "2026-01-18T23:00:05Z")).toBe(
      "2026-01-18T23:00:00.000Z",
    );
    expect(since("2026-01-16T09:00:00Z", "2026-01-18T23:00:05Z")).toBe(
      "2026-01-16T09:00:00.000Z",
    );
    expect(since("2026-01-17T09:00:00Z", "2026-01-17T10:00:00Z")).toBe(
      "2026-01-17T09:00:00.000Z",
    );
  });
});
