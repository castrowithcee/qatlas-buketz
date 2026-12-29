import { describe, expect, it } from "vitest";
import {
  deadlineText,
  labelOf,
  quickAddOf,
  shortDate,
  withDuties,
  type Control,
} from "./values";

describe("deadlineText", () => {
  const now = new Date("2026-03-11T00:30:00Z");

  it("is overdue once the day of an all-day deadline ends in UTC", () => {
    expect(deadlineText({ date: "2026-03-10" }, "open", now)).toEqual({
      text: "10.03.2026",
      overdue: true,
    });
    expect(deadlineText({ date: "2026-03-11" }, "open", now).overdue).toBe(
      false,
    );
  });

  it("is never overdue for a finished task", () => {
    expect(deadlineText({ date: "2020-01-01" }, "done", now).overdue).toBe(
      false,
    );
  });

  it("shows a time in its zone and names another zone than the default", () => {
    const at = "2026-03-10T08:00:00.000Z";
    expect(
      deadlineText({ at, timeZone: "Europe/Berlin" }, "open", now).text,
    ).toBe("10.03.2026, 09:00 Uhr");
    expect(deadlineText({ at, timeZone: "UTC" }, "open", now).text).toBe(
      "10.03.2026, 08:00 Uhr (UTC)",
    );
  });
});

describe("a deadline in the calendar of an account", () => {
  // 01:30 on the 11th in Berlin, 20:30 on the 10th in New York.
  const now = new Date("2026-03-11T00:30:00Z");

  it("reads as it falls on the days there", () => {
    const deadline = { at: "2026-03-10T23:15:00.000Z", timeZone: "UTC" };
    const there = (zone: string) => [
      deadlineText(deadline, "open", now, zone).text,
      shortDate(deadline, now, zone),
    ];
    expect(there("Europe/Berlin")).toEqual([
      "11.03.2026, 00:15 Uhr",
      "11. März",
    ]);
    expect(there("America/New_York")).toEqual([
      "10.03.2026, 19:15 Uhr",
      "10. März",
    ]);
  });

  it("is overdue once its day is over there", () => {
    const deadline = { date: "2026-03-10" };
    const overdue = (zone: string, category = "open") =>
      deadlineText(deadline, category, now, zone).overdue;
    expect(overdue("Europe/Berlin")).toBe(true);
    expect(overdue("America/New_York")).toBe(false);
    expect(overdue("Europe/Berlin", "done")).toBe(false);
  });
});

describe("quickAddOf", () => {
  const field = (fieldId: string, rest: object = {}) => ({
    fieldId,
    name: fieldId,
    type: "text" as const,
    archived: false,
    defaultValue: null,
    required: true,
    options: [],
    ...rest,
  });
  const source: Parameters<typeof quickAddOf>[0] = {
    task: null,
    statuses: [],
    types: [],
    labels: [],
    people: [],
    peopleAt: { placeIds: ["p"] },
    fields: [
      field("asked"),
      field("preset", { defaultValue: "x" }),
      field("optional", { required: false }),
      field("archived", { archived: true }),
      field("empty", { type: "single_select" }),
      // Its default can no longer be chosen.
      field("gone", {
        type: "single_select",
        defaultValue: "old",
        options: [{ id: "new", name: "New", active: true }],
      }),
    ],
  };

  it("asks for the required fields without a usable default", () => {
    expect(quickAddOf(source).required.map(({ label }) => label)).toEqual([
      "asked",
      "gone",
    ]);
  });

  it("leaves people to the search, also where a field needs one", () => {
    const asked = quickAddOf({
      ...source,
      fields: [field("who", { type: "person" })],
    });
    const at = { placeIds: ["p"] };
    expect(asked.assignees).toEqual({ kind: "assignees", at });
    expect(asked.required).toMatchObject([
      { label: "who", choices: [], people: { kind: "viewers", at } },
    ]);
  });
});

describe("withDuties", () => {
  const control = (id: string): Control => ({
    name: `field.${id}`,
    label: id,
    kind: "text",
    field: { id, type: "text" },
  });
  const marked = withDuties(
    ["own", "hidden", "both", "free"].map(control),
    [
      { id: "own", projects: [{}], hiddenProject: false },
      { id: "hidden", projects: [], hiddenProject: true },
      { id: "both", projects: [{}], hiddenProject: true },
    ],
    [{ id: "hidden" }],
  );

  it("says who needs a field without saying more about hidden projects", () => {
    expect(marked.map(labelOf)).toEqual([
      "own (Pflicht)",
      "hidden (Pflicht in einem weiteren Projekt)",
      "both (Pflicht)",
      "free",
    ]);
  });

  it("marks the empty ones", () => {
    expect(marked.map(({ missing }) => missing ?? false)).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });
});
