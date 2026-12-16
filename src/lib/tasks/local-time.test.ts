import { describe, expect, it } from "vitest";
import { fromLocalTime, toLocalTime } from "./local-time";

const zone = "Europe/Berlin";

describe("local time", () => {
  it.each([
    ["2027-01-15", "09:30", "2027-01-15T08:30:00.000Z"],
    ["2027-07-15", "09:30", "2027-07-15T07:30:00.000Z"],
    ["2027-03-28", "03:30", "2027-03-28T01:30:00.000Z"],
    ["2027-10-31", "02:30", "2027-10-31T00:30:00.000Z"], // occurs twice
  ])("converts %s %s both ways", (date, time, at) => {
    expect(fromLocalTime({ date, time }, zone)).toBe(at);
    expect(toLocalTime(at, zone)).toEqual({ date, time });
  });

  it("moves a skipped time behind the gap", () => {
    const at = fromLocalTime({ date: "2027-03-28", time: "02:30" }, zone)!;
    expect(toLocalTime(at, zone)).toEqual({
      date: "2027-03-28",
      time: "03:30",
    });
  });

  it("refuses what is no time or no zone", () => {
    expect(fromLocalTime({ date: "", time: "09:30" }, zone)).toBeNull();
    expect(
      fromLocalTime({ date: "2027-01-15", time: "09:30" }, "Nirgendwo"),
    ).toBeNull();
  });
});
