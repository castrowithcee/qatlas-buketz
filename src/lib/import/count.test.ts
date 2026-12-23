import { describe, expect, it } from "vitest";
import type { ComparedItem } from "./comparison";
import { countItem, nothingCounted, reconcile } from "./count";

const data: ComparedItem["data"] = {
  id: "1",
  title: "T",
  parent: "p",
  blockedBy: ["a", "a", "b"],
  customFields: [
    { name: "Effort", value: 0 },
    { name: "Empty", value: "  " },
    { name: "Unknown", value: "x" },
    { name: "Several", value: ["o1", "o2"] },
  ],
  comments: [
    { id: "c1", author: "M", createdAt: "2026-01-01T00:00:00.000Z", body: "x" },
  ],
};
const task: NonNullable<ComparedItem["task"]> = {
  id: "t1",
  version: 1,
  title: "T",
  description: "",
  descriptionRevision: 0,
  status: "s",
  type: null,
  priority: "none",
  milestone: false,
  labels: [],
  assignee: null,
  planned: null,
  deadline: null,
  customFields: { effort: 0, several: ["o1", "o2"], other: "y" },
  parent: { id: "tp" },
  hiddenParent: false,
  blockedBy: [{ id: "ta" }, { id: "tb" }],
};
const values = new Map<string, unknown>([
  ["title", "T"],
  ["customFields.effort", 0],
  ["customFields.empty", null],
  ["customFields.several", ["o1", "o2"]],
]);
const item: ComparedItem = {
  number: 1,
  data,
  taskId: "t1",
  task,
  values,
  changes: [],
  unmapped: [],
  errors: [],
  newComments: [],
};
const count = (...items: ComparedItem[]) => {
  const total = nothingCounted();
  for (const one of items) countItem(total, one, reconcile(one));
  return total;
};

describe("the reconciliation of a task", () => {
  it("counts the same on both sides once everything is there", () => {
    const [, , , ...mapped] = data.customFields!;
    const all = { ...data, customFields: [data.customFields![0]!, ...mapped] };
    expect(count({ ...item, data: all })).toMatchObject({
      tasks: { source: 1, buketz: 1, different: 0, missing: 0, trashed: 0 },
      subtasks: { source: 1, buketz: 1 },
      dependencies: { source: 2, buketz: 2 },
      fieldValues: { source: 2, buketz: 2 },
      comments: { source: 1 },
      unmapped: 0,
    });
  });

  it("counts nothing in Buketz that the source does not speak of", () => {
    const silent = {
      ...item,
      data: { id: "1", title: "T" },
      values: new Map(),
    };
    expect(count(silent)).toMatchObject({
      subtasks: { source: 0, buketz: 0 },
      dependencies: { source: 0, buketz: 0 },
      fieldValues: { source: 0, buketz: 0 },
    });
    // Empty in the source is something else.
    const empty = { ...data, parent: null, blockedBy: [], customFields: [] };
    expect(count({ ...item, data: empty })).toMatchObject({
      subtasks: { source: 0, buketz: 1 },
      dependencies: { source: 0, buketz: 2 },
    });
  });

  it("shows what is lacking, missing and in the trash", () => {
    const unmapped = {
      field: "customFields",
      name: "Unknown",
      value: "x",
      reason: "not_mapped" as const,
      message: null,
    };
    const lacking = { ...item, unmapped: [unmapped] };
    const missing = { ...item, taskId: null, task: null };
    const trashed = { ...item, task: null };
    expect(count(item, lacking, missing, trashed)).toMatchObject({
      tasks: { source: 4, buketz: 2, different: 1, missing: 1, trashed: 1 },
      subtasks: { source: 4, buketz: 2 },
      fieldValues: { source: 12, buketz: 4 },
      unmapped: 1,
    });
    expect(
      reconcile({
        ...missing,
        changes: [{ field: "title", oldValue: null, newValue: "T" }],
        newComments: ["c1"],
      }),
    ).toEqual({
      outcome: "missing",
      taskId: null,
      changes: [],
      unmapped: [],
      missingReferences: [],
      missingComments: [],
    });
    // The execution tells about cycles.
    const errors = [
      { code: "cycle" as const, field: "parent" as const, references: ["p"] },
    ];
    expect(reconcile({ ...item, errors }).outcome).toBe("complete");
    const missingReference = {
      ...errors[0]!,
      code: "missing_reference" as const,
    };
    expect(reconcile({ ...item, errors: [missingReference] })).toMatchObject({
      outcome: "different",
      missingReferences: [{ field: "parent", references: ["p"] }],
    });
  });
});
