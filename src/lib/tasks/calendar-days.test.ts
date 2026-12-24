import { describe, expect, it } from "vitest";
import {
  addMonths,
  dayOf,
  deadlineOn,
  isOver,
  monthDays,
  todayIn,
} from "./calendar-days";
import { fromLocalTime, toLocalTime } from "./local-time";

const BERLIN = "Europe/Berlin";
const NEW_YORK = "America/New_York";
const AUCKLAND = "Pacific/Auckland";
/** A deadline as somebody enters it: the clock and the time zone it is read in. */
const at = (date: string, time: string, timeZone: string) => ({
  at: fromLocalTime({ date, time }, timeZone)!,
  timeZone,
});

describe("the days of a month", () => {
  it("are the whole weeks it touches", () => {
    const december = monthDays("2026-12");
    expect([december[0], december.at(-1), december.length]).toEqual([
      "2026-11-30",
      "2027-01-03",
      35,
    ]);
    // Monday the first to Sunday the 28th, and a month that begins on a Sunday.
    expect(monthDays("2027-02")).toHaveLength(28);
    expect(monthDays("2026-03")).toHaveLength(42);
    // A day without an hour is a day.
    expect(new Set(monthDays("2026-03")).size).toBe(42);
  });

  it("go on over the end of the year", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });
});

describe("the day of a deadline", () => {
  it("depends on the time zone of the reader only with a time", () => {
    const late = at("2026-12-24", "23:30", NEW_YORK);
    expect(dayOf(late, NEW_YORK)).toBe("2026-12-24");
    expect(dayOf(late, BERLIN)).toBe("2026-12-25");
    for (const zone of [NEW_YORK, BERLIN, AUCKLAND]) {
      expect(dayOf({ date: "2026-12-24" }, zone)).toBe("2026-12-24");
    }
  });

  it("is over with the day of the reader", () => {
    // 00:30 on the 25th in Berlin, still the 24th in New York and in UTC.
    const now = new Date("2026-12-24T23:30:00Z");
    expect(todayIn(BERLIN, now)).toBe("2026-12-25");
    expect(isOver({ date: "2026-12-24" }, BERLIN, now)).toBe(true);
    expect(isOver({ date: "2026-12-24" }, NEW_YORK, now)).toBe(false);
    expect(isOver(at("2026-12-25", "00:29", BERLIN), NEW_YORK, now)).toBe(true);
    expect(isOver(at("2026-12-25", "00:31", BERLIN), BERLIN, now)).toBe(false);
  });
});

describe("moving a deadline to a day", () => {
  it("sets and removes one without a time", () => {
    const day = { date: "2027-01-05" };
    expect(deadlineOn(null, day.date, BERLIN)).toEqual(day);
    expect(deadlineOn({ date: "2026-12-24" }, day.date, AUCKLAND)).toEqual(day);
    expect(deadlineOn(at("2026-12-24", "10:00", BERLIN), null, BERLIN)).toBe(
      null,
    );
  });

  it.each([
    ["the same zone", "2026-12-24", "10:00", BERLIN, BERLIN],
    ["late in New York", "2026-12-24", "23:30", NEW_YORK, BERLIN],
    ["early in Auckland", "2026-12-24", "00:15", AUCKLAND, BERLIN],
    [
      "just after midnight, read in New York",
      "2026-12-24",
      "00:05",
      BERLIN,
      NEW_YORK,
    ],
    [
      "just before midnight, read in Auckland",
      "2026-12-24",
      "23:55",
      BERLIN,
      AUCKLAND,
    ],
  ])("keeps the time and its zone: %s", (_, date, time, zone, reader) => {
    const deadline = at(date, time, zone);
    // Over the changes of the clock in both halves of the year and over the end of the year.
    for (const day of [
      "2026-12-31",
      "2027-03-14",
      "2027-03-28",
      "2027-10-31",
    ]) {
      const moved = deadlineOn(deadline, day, reader)!;
      expect(dayOf(moved, reader), day).toBe(day);
      expect(moved).toMatchObject({ timeZone: zone });
      expect(toLocalTime((moved as { at: string }).at, zone).time).toBe(time);
    }
  });

  it("stands on the day also when that day lacks the time", () => {
    // 28 March has 23 hours in Berlin: 22:30 in UTC is 23:30 on the 27th, or 00:30 on the 29th.
    const deadline = at("2026-07-01", "22:30", "UTC");
    const moved = deadlineOn(deadline, "2027-03-28", BERLIN)!;
    expect(dayOf(moved, BERLIN)).toBe("2027-03-28");
    expect(moved).toEqual({ at: "2027-03-27T23:30:00.000Z", timeZone: "UTC" });
  });

  it("keeps the seconds of a deadline from the API", () => {
    expect(
      deadlineOn(
        { at: "2026-12-24T22:59:59.500Z", timeZone: BERLIN },
        "2026-12-26",
        BERLIN,
      ),
    ).toEqual({ at: "2026-12-26T22:59:59.500Z", timeZone: BERLIN });
  });
});
