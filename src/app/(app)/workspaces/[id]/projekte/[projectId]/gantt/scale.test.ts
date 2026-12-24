import { describe, expect, it } from "vitest";
import { dateOfDay, dayNumber, weekday } from "@/lib/tasks/calendar-days";
import {
  dayAt,
  dayLabels,
  fit,
  labelled,
  monthLabels,
  rangeOf,
  scaleFor,
  scaleOf,
  xOf,
} from "./scale";

const TODAY = dayNumber("2026-12-22");
const bar = (start: string, end: string) => ({
  start: dayNumber(start),
  end: dayNumber(end),
});
const lastOf = ({ start, length }: { start: number; length: number }) =>
  start + length - 1;

describe("the days of the chart", () => {
  it("begin on a Monday and have room around tasks and today", () => {
    const range = rangeOf([bar("2026-12-03", "2028-05-31")], TODAY);
    expect(weekday(range.start)).toBe(0);
    expect(dateOfDay(range.start)).toBe("2026-11-23");
    expect(dateOfDay(lastOf(range))).toBe("2028-06-28");
    const alone = rangeOf([], TODAY);
    expect(alone.start).toBeLessThan(TODAY);
    expect(alone.length).toBe(420);
  });

  it("end where a date far away would stretch them, which stands at the edge", () => {
    const far = [
      bar("1990-01-01", "1990-02-01"),
      bar("2026-12-30", "9999-12-24"),
    ];
    const range = rangeOf(far, TODAY);
    expect(range.length).toBeLessThan(16 * 366);
    expect(fit(far[0]!, range)).toEqual({
      at: 0,
      length: 1,
      isCutBefore: true,
      isCutAfter: false,
    });
    const open = fit(far[1]!, range);
    expect(open).toMatchObject({ isCutBefore: false, isCutAfter: true });
    expect(open.at + open.length).toBe(range.length);
    expect(fit(bar("9999-01-01", "9999-12-24"), range)).toMatchObject({
      at: range.length - 1,
      length: 1,
    });
  });

  it("show a task that begins after its deadline on the last day", () => {
    const turned = bar("2027-01-10", "2027-01-04");
    const range = rangeOf([turned], TODAY);
    expect(fit(turned, range)).toMatchObject({
      at: turned.end - range.start,
      length: 1,
    });
  });

  it("lead from a day to its place and back", () => {
    const range = rangeOf([], TODAY);
    for (const width of [28, 16, 9, 6.4]) {
      const x = xOf(range, TODAY, width);
      expect(dayAt(range, x, width)).toBeCloseTo(TODAY);
      expect(Math.floor(dayAt(range, x + width / 2, width))).toBe(TODAY);
      expect(Math.floor(dayAt(range, x - 1, width))).toBe(TODAY - 1);
    }
  });
});

describe("the labels", () => {
  const range = rangeOf([bar("2026-12-07", "2027-02-10")], TODAY);
  const all = { at: 0, length: range.length };

  it("name each day, each Monday or every other one", () => {
    expect(dayLabels(range, "days", all)).toHaveLength(range.length);
    for (const [scale, step] of [
      ["weeks", 7],
      ["months", 14],
    ] as const) {
      const labels = dayLabels(range, scale, all);
      expect(labels[1]!.at).toBe(step);
      expect(labels.every(({ at }) => weekday(range.start + at) === 0)).toBe(
        true,
      );
    }
  });

  it("name the months without a gap, short where there is little room", () => {
    const labels = monthLabels(range, "months", all);
    expect(labels.slice(0, 3).map(({ text }) => text)).toEqual([
      "",
      "Dezember 2026",
      "Januar 2027",
    ]);
    for (const [index, { at, length }] of labels.entries()) {
      expect(labels[index + 1]?.at ?? range.length).toBe(at + length);
    }
  });

  it("are only there around what is seen", () => {
    const years = { start: range.start, length: 5000 };
    const seen = labelled(years, years.start + 2000, years.start + 2035);
    expect(seen.at).toBeLessThanOrEqual(2000);
    expect(seen.at + seen.length).toBeGreaterThanOrEqual(2035);
    expect(dayLabels(years, "days", seen).length).toBeLessThan(400);
    const months = monthLabels(years, "days", seen);
    expect(months.length).toBeLessThan(15);
    expect(months[0]!.at).toBeLessThanOrEqual(seen.at);
    // Behind the last day there is nothing.
    const end = labelled(years, years.start + 4990, years.start + 5100);
    expect(end.at + end.length).toBe(5000);
  });

  it("have a scale also when the device remembers nonsense", () => {
    expect(scaleOf("months")).toBe("months");
    expect(scaleOf(undefined)).toBe("weeks");
    expect(scaleOf("constructor")).toBe("weeks");
  });
});

it("names the scale that has room for its labels", () => {
  expect([44, 24, 23, 9, 8.9, 4].map(scaleFor)).toEqual([
    "days",
    "days",
    "weeks",
    "weeks",
    "months",
    "months",
  ]);
});
