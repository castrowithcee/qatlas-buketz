import { describe, expect, it } from "vitest";
import type { TaskDate } from "@/lib/tasks/rules";
import { movedDates, stepOf, type Movable, type Part } from "./move";

const on = (date: string) => ({ date });
const task = (
  planned: TaskDate | null,
  deadline: TaskDate,
  milestone = false,
): Movable => ({ id: "a", planned, deadline, milestone });
const BERLIN = { skipWeekends: false, timeZone: "Europe/Berlin" };
const WORKDAYS = { ...BERLIN, skipWeekends: true };

// The 3rd is a Monday.
const week = task(on("2031-03-03"), on("2031-03-07"));
const moved = (one: Movable, part: Part, days: number, options = BERLIN) => {
  const dates = movedDates(one, part, days, options);
  return (
    dates &&
    [dates.planned, dates.deadline].map((it) => it && Object.values(it)[0])
  );
};

describe("movedDates", () => {
  it("moves the bar or one of its ends, and no end beyond the other", () => {
    expect(moved(week, "all", 3)).toEqual(["2031-03-06", "2031-03-10"]);
    expect(moved(week, "start", -2)).toEqual(["2031-03-01", "2031-03-07"]);
    expect(moved(week, "start", 9)).toEqual(["2031-03-07", "2031-03-07"]);
    expect(moved(week, "end", 2)).toEqual(["2031-03-03", "2031-03-09"]);
    expect(moved(week, "end", -9)).toEqual(["2031-03-03", "2031-03-03"]);
    expect(moved(week, "all", 0)).toEqual(["2031-03-03", "2031-03-07"]);
  });

  it("makes a span of a deadline alone only at its ends", () => {
    const due = task(null, on("2031-03-07"));
    expect(moved(due, "all", 1)).toEqual([null, "2031-03-08"]);
    expect(moved(due, "start", -2)).toEqual(["2031-03-05", "2031-03-07"]);
    expect(moved(due, "start", 2)).toEqual([null, "2031-03-07"]);
    expect(moved(due, "end", 2)).toEqual(["2031-03-07", "2031-03-09"]);
    expect(moved(due, "end", -2)).toEqual([null, "2031-03-07"]);
  });

  it("only moves a milestone, and leaves its planned day", () => {
    const milestone = task(on("2031-02-01"), on("2031-03-07"), true);
    for (const part of ["all", "start", "end"] as const) {
      expect(moved(milestone, part, 2)).toEqual(["2031-02-01", "2031-03-09"]);
    }
  });

  it("keeps the time, also over the change of the clock", () => {
    const timed = task(on("2031-03-28"), {
      at: "2031-03-29T08:00:00.000Z",
      timeZone: "Europe/Berlin",
    });
    expect(moved(timed, "all", 1)).toEqual([
      "2031-03-29",
      "2031-03-30T07:00:00.000Z",
    ]);
  });

  it("counts from the dates and not from what is seen of them", () => {
    const far = task(on("2025-01-01"), on("2090-01-01"));
    expect(moved(far, "all", 1)).toEqual(["2025-01-02", "2090-01-02"]);
  });

  it("knows where a task cannot lie", () => {
    expect(
      moved(task(on("2031-03-09"), on("2031-03-07")), "all", 1),
    ).toBeNull();
    expect(moved(task(null, on("9999-12-24")), "all", 1)).toBeNull();
    expect(moved(task(null, on("9999-12-31")), "end", 9)).toBeNull();
  });

  it("goes over a skipped weekend, with the keys in both directions", () => {
    const step = (one: Movable, part: Part, direction: 1 | -1) =>
      moved(one, part, stepOf(one, part, direction, WORKDAYS), WORKDAYS);
    expect(step(week, "all", -1)).toEqual(["2031-02-28", "2031-03-06"]);
    expect(step(week, "end", 1)).toEqual(["2031-03-03", "2031-03-10"]);
    const monday = task(on("2031-03-06"), on("2031-03-10"));
    expect(step(monday, "end", -1)).toEqual(["2031-03-06", "2031-03-07"]);
    const friday = task(null, on("2031-03-07"));
    expect(step(friday, "all", 1)).toEqual([null, "2031-03-10"]);
    expect(stepOf(monday, "end", -1, BERLIN)).toBe(-1);
  });
});
