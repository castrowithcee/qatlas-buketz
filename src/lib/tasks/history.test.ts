import { describe, expect, it } from "vitest";
import { historyOf } from "./history";

const task = {
  title: "A",
  description: "secret text",
  status: "s1",
  type: null,
  priority: "none" as const,
  milestone: false,
  labels: ["l1"],
  assignee: null,
  planned: null,
  deadline: { date: "2026-01-01" },
  customFields: { f1: 0, f2: "x" },
};

describe("historyOf", () => {
  it("is empty without a difference", () => {
    expect(historyOf(task, structuredClone(task))).toEqual([]);
  });

  it("names every changed field with both values", () => {
    expect(
      historyOf(task, {
        ...task,
        title: "B",
        milestone: true,
        labels: [],
        deadline: null,
        customFields: { f1: false, f3: ["o"] },
      }),
    ).toEqual([
      { field: "title", oldValue: "A", newValue: "B" },
      { field: "milestone", oldValue: false, newValue: true },
      { field: "labels", oldValue: ["l1"], newValue: [] },
      { field: "deadline", oldValue: { date: "2026-01-01" }, newValue: null },
      { field: "customFields.f1", oldValue: 0, newValue: false },
      { field: "customFields.f2", oldValue: "x", newValue: null },
      { field: "customFields.f3", oldValue: null, newValue: ["o"] },
    ]);
  });

  it("keeps only the length of a description, also when that stays the same", () => {
    const changes = historyOf(task, { ...task, description: "public text" });
    expect(changes).toEqual([
      {
        field: "description",
        oldValue: { length: 11 },
        newValue: { length: 11 },
      },
    ]);
  });
});
