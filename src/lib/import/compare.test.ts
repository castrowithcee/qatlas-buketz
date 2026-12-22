import { describe, expect, it } from "vitest";
import {
  addLinks,
  differences,
  mapTask,
  mappingContext,
  type CurrentTask,
} from "./compare";
import type { ImportedTask } from "./format";
import { resolveMapping, type Targets } from "./mapping";

const entry = (id: string, name = id) => ({ id, name });
const field = (id: string, type: Targets["field"][number]["type"]) => ({
  ...entry(id),
  type,
  options: type.endsWith("select") ? [entry("a"), entry("b")] : [],
});
const targets: Targets = {
  status: [entry("open")],
  type: [entry("bug")],
  label: [entry("l1"), entry("l2")],
  person: [entry("mia")],
  field: [
    field("text", "text"),
    field("number", "number"),
    field("date", "date"),
    field("check", "checkbox"),
    field("one", "single_select"),
    field("many", "multi_select"),
    field("who", "person"),
  ],
};
const map = (task: Partial<ImportedTask>) => {
  const complete = { id: "1", title: "T", ...task };
  return mapTask(
    complete,
    mappingContext(resolveMapping([complete], [], targets), targets),
  );
};
const custom = (fields: Record<string, unknown>) => ({
  customFields: Object.entries(fields).map(([name, value]) => ({
    name,
    value: value as string,
  })),
});
const current: CurrentTask = {
  id: "t1",
  title: "T",
  description: "Text",
  status: "open",
  type: "bug",
  priority: "high",
  milestone: true,
  labels: ["l1", "l2"],
  assignee: "mia",
  planned: { date: "2026-01-02" },
  deadline: { at: "2026-01-02T10:00:00.000Z", timeZone: "Europe/Berlin" },
  customFields: { number: 0, check: false, many: ["a", "b"], text: "x" },
  parent: { id: "p" },
  hiddenParent: false,
  blockedBy: [{ id: "b1" }],
};
const diff = (task: Partial<ImportedTask>, to: CurrentTask | null = current) =>
  differences(map(task).values, to, () => null);

describe("mapping a task", () => {
  it("lists every value without a counterpart on its own", () => {
    const { values, unmapped } = map({
      status: "x",
      type: "y",
      assignee: "z",
      labels: ["l1", "l9", "l8", "l9"],
      ...custom({ many: ["a", "c"], one: "c", who: "z", fremd: 0, leer: null }),
    });
    expect(
      unmapped.map((u) => [u.field, u.name, u.value, u.reason, u.message]),
    ).toEqual([
      ["status", null, "x", "not_mapped", null],
      ["type", null, "y", "not_mapped", null],
      ["assignee", null, "z", "not_mapped", null],
      ["labels", null, "l9", "not_mapped", null],
      ["labels", null, "l8", "not_mapped", null],
      ["customFields", "many", "c", "not_mapped", null],
      ["customFields", "one", "c", "not_mapped", null],
      ["customFields", "who", "z", "not_mapped", null],
      ["customFields", "fremd", 0, "not_mapped", null],
    ]);
    expect(Object.fromEntries(values)).toEqual({
      title: "T",
      labels: ["l1"],
      "customFields.many": ["a"],
    });
  });

  it("checks the type of each field and keeps empty, 0 and false apart", () => {
    const wrong = {
      number: "5",
      date: "2026-02-30",
      check: "true",
      one: ["a"],
      many: true,
      who: 7,
      text: 1,
    };
    const { values, unmapped } = map(custom(wrong));
    expect([...values.keys()]).toEqual(["title"]);
    expect(unmapped.map(({ name, value }) => [name, value])).toEqual(
      Object.entries(wrong),
    );
    for (const { reason, message } of unmapped) {
      expect(reason).toBe("invalid_value");
      expect(message).toMatch(/^Expected /);
    }
    expect(
      Object.fromEntries(
        map(custom({ number: 0, check: false, text: " ", many: [], one: null }))
          .values,
      ),
    ).toEqual({
      title: "T",
      "customFields.number": 0,
      "customFields.check": false,
      "customFields.text": null,
      "customFields.many": null,
      "customFields.one": null,
    });
  });
});

describe("differences", () => {
  it("are none for what is the same or not mentioned", () => {
    expect(diff({})).toEqual([]);
    expect(
      diff({
        description: "Text",
        status: "open",
        type: "bug",
        priority: "high",
        milestone: true,
        labels: ["l2", "l1"],
        assignee: "mia",
        planned: { date: "2026-01-02" },
        deadline: { at: "2026-01-02T10:00:00.000Z", timeZone: "Europe/Berlin" },
        ...custom({ number: 0, check: false, many: ["b", "a"], one: null }),
      }),
    ).toEqual([]);
  });

  it("name old and new values, emptied ones included", () => {
    expect(
      diff({
        title: "N",
        type: null,
        labels: [],
        planned: null,
        deadline: { date: "2026-01-02" },
        ...custom({ number: null, check: true, one: "a", many: ["a"] }),
      }),
    ).toEqual(
      [
        ["title", "T", "N"],
        ["type", "bug", null],
        ["labels", ["l1", "l2"], []],
        ["planned", { date: "2026-01-02" }, null],
        ["deadline", current.deadline, { date: "2026-01-02" }],
        ["customFields.number", 0, null],
        ["customFields.check", false, true],
        ["customFields.one", null, "a"],
        ["customFields.many", ["a", "b"], ["a"]],
      ].map(([name, oldValue, newValue]) => ({
        field: name,
        oldValue,
        newValue,
      })),
    );
  });

  it("are everything a new task would hold", () => {
    expect(
      diff(
        {
          description: "",
          priority: "none",
          milestone: false,
          labels: [],
          type: null,
          status: "open",
          ...custom({ number: 0, check: false, text: null }),
        },
        null,
      ).map(({ field: name, oldValue, newValue }) => [
        name,
        oldValue,
        newValue,
      ]),
    ).toEqual([
      ["title", null, "T"],
      ["status", null, "open"],
      ["customFields.number", null, 0],
      ["customFields.check", null, false],
    ]);
  });

  it("compare parent and dependencies by the task", () => {
    const refer = (originId: string, taskId: string | null) => ({
      originId,
      taskId,
      hidden: false,
    });
    const linked = (
      links: Partial<Parameters<typeof addLinks>[1]>,
      to: CurrentTask,
    ) => {
      const mapped = map({});
      addLinks(mapped, { errors: [], trashed: [], ...links });
      return differences(mapped.values, to, (id) => (id === "p" ? "P" : null));
    };
    expect(
      linked(
        { parent: refer("P", "p"), blockedBy: [refer("B", "b1")] },
        current,
      ),
    ).toEqual([]);
    expect(
      linked({ parent: null, blockedBy: [refer("N", null)] }, current),
    ).toEqual([
      { field: "parent", oldValue: refer("P", "p"), newValue: null },
      {
        field: "blockedBy",
        oldValue: [{ originId: null, taskId: "b1", hidden: false }],
        newValue: [refer("N", null)],
      },
    ]);
    // Only that there is one.
    expect(
      linked(
        { parent: null },
        { ...current, parent: null, hiddenParent: true },
      ),
    ).toEqual([
      {
        field: "parent",
        oldValue: { originId: null, taskId: null, hidden: true },
        newValue: null,
      },
    ]);
  });
});
