import { describe, expect, it } from "vitest";
import { draftOf, offeredFields, ruleOf, type RuleChoices } from "./draft";
import type { EntryField } from "../tabellen/[tableId]/types";
import { ruleField } from "./rule-data";

const entryField = (
  id: string,
  type: EntryField["type"],
  rest: Partial<EntryField> = {},
): EntryField => ({
  id,
  name: id,
  description: "",
  type,
  format: null,
  options: [],
  required: false,
  defaultValue: null,
  reads: null,
  ...rest,
});

const choices: RuleChoices = {
  tables: [
    {
      id: "t",
      name: "Weine",
      fields: [
        ruleField(entryField("stock", "number")),
        ruleField(entryField("who", "person")),
        ruleField(entryField("live", "formula", { isKept: false })),
        ruleField(entryField("sum", "lookup")),
        ruleField(entryField("free", "button", { label: "Frei" })),
        ruleField(entryField("used", "button")),
      ],
    },
  ],
  projects: [{ id: "p", name: "Lager" }],
  people: [{ id: "a", name: "Anna" }],
  peopleScope: { kind: "viewers", at: { placeIds: ["b"] } },
  webhooks: [{ id: "w", name: "https://example.org/hook" }],
  taken: { used: "r" },
};
const ids = (use: Parameters<typeof offeredFields>[2], rule?: string) =>
  offeredFields(choices, "t", use, rule).map(({ id }) => id);

describe("what a rule of a base can name", () => {
  it("offers only fields that hold their values", () => {
    expect(ids("watched")).toEqual(["stock", "who"]);
    expect(ids("settable")).toEqual(["stock", "who"]);
    expect(ids("person")).toEqual(["who"]);
  });

  it("offers a button with a rule to that rule alone", () => {
    expect(ids("button")).toEqual(["free"]);
    expect(ids("button", "r")).toEqual(["free", "used"]);
  });
});

describe("ruleOf", () => {
  const task = {
    then: "create_task" as const,
    projectId: "p",
    title: "{Name} nachbestellen",
  };

  it("builds the rule that reorders below 12", () => {
    const draft = {
      ...draftOf(choices),
      ...task,
      on: "entry.field_changed" as const,
      fieldId: "stock",
      when: { stock: { comparison: "lt" as const, value: "12" } },
    };
    expect(ruleOf(draft, choices)).toEqual({
      trigger: {
        type: "entry.field_changed",
        tableId: "t",
        fieldId: "stock",
        comparison: "lt",
        value: 12,
      },
      action: {
        type: "create_task",
        projectId: "p",
        title: "{Name} nachbestellen",
      },
    });
  });

  it("says at which part something is missing", () => {
    const draft = { ...draftOf(choices), ...task };
    expect(
      ruleOf({ ...draft, on: "entry.button_pressed" }, choices),
    ).toMatchObject({ part: "trigger" });
    expect(ruleOf({ ...draft, title: "{Projekt}" }, choices)).toMatchObject({
      part: "action",
    });
  });

  it("calls a webhook of the base, but not one that is gone", () => {
    const stored = {
      trigger: { type: "entry.created" as const, tableId: "t" },
      action: { type: "call_webhook" as const, webhookId: "w" },
    };
    expect(ruleOf(draftOf(choices, stored), choices)).toEqual(stored);
    const gone = {
      ...stored,
      action: { type: "call_webhook" as const, webhookId: "x" },
    };
    expect(ruleOf(draftOf(choices, gone), choices)).toMatchObject({
      part: "action",
    });
  });

  it("starts for a button asked for and keeps a stored rule", () => {
    const button = draftOf(choices, undefined, {
      tableId: "t",
      fieldId: "free",
    });
    expect(button.on).toBe("entry.button_pressed");
    const stored = {
      id: "r",
      trigger: {
        type: "entry.button_pressed" as const,
        tableId: "t",
        fieldId: "used",
      },
      action: { type: "notify" as const, fieldId: "who" },
    };
    expect(ruleOf(draftOf(choices, stored), choices, "r")).toEqual({
      trigger: stored.trigger,
      action: stored.action,
    });
  });
});
