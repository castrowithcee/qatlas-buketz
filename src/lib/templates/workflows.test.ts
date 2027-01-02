import { describe, expect, it } from "vitest";
import {
  ruleOfWorkflow,
  workflowOfRule,
  type AnyRule,
} from "@/lib/automations/as-workflow";
import type { BaseFieldType } from "@/lib/fields/value";
import type { Workflow } from "@/lib/workflows/schema";
import type { Omitted } from "./rules";
import {
  carriedWorkflow,
  carryBoth,
  kindOfType,
  lostWorkflow,
} from "./workflows";

const id = (n: number) =>
  `0b0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const [PERSON, LABEL, OPTION, PROJECT, NEW_LABEL, NEW_OPTION] = [
  1, 2, 3, 4, 12, 13,
].map(id) as [string, string, string, string, string, string];
const FIELD = { person: id(20), date: id(21), select: id(22), text: id(23) };
const NEW = { select: id(32), text: id(33), table: id(45) };
const [TABLE, LINK, TAKEN] = [id(40), id(41), id(42)];
const types = new Map<string, BaseFieldType>([
  [FIELD.person, "person"],
  [FIELD.date, "date"],
  [FIELD.select, "single_select"],
  [FIELD.text, "text"],
]);
const ids = new Map([
  [LABEL, NEW_LABEL],
  [OPTION, NEW_OPTION],
  [FIELD.person, FIELD.person],
  [FIELD.date, FIELD.date],
  [FIELD.select, NEW.select],
  [FIELD.text, NEW.text],
  [TABLE, NEW.table],
  [LINK, LINK],
]);
const carry = (workflow: Workflow, known = ids) =>
  carriedWorkflow(workflow, {
    idOf: (it) => known.get(it),
    kindOf: (field) =>
      field === LINK ? "entry" : kindOfType(types.get(field)),
    isTaken: (entry) => entry === TAKEN,
  });
const carriedRule = (rule: AnyRule, known = ids) => {
  const next = carry(workflowOfRule(rule), known);
  return next && ruleOfWorkflow(next);
};

const created = { type: "task.created" } as const;
const rule = (action: unknown, trigger: unknown = created): AnyRule =>
  ({ trigger, action }) as AnyRule;
const nobody = { type: "notify", accountId: null };

const several = (
  { status, title, value }: { status: string; title: string; value: string },
  select = FIELD.select,
  text = FIELD.text,
): Workflow => ({
  version: 1,
  steps: [
    { id: "start", type: "task.created", settings: {} },
    {
      id: "check",
      type: "flow.if",
      settings: {
        match: "all",
        conditions: [
          { data: "start.task.status", comparison: "eq", values: [status] },
          {
            data: `start.task.customFields.${select}`,
            ...{ comparison: "ne", values: [value, null] },
          },
        ],
      },
      position: { x: 10, y: 20 },
    },
    {
      id: "follow",
      type: "task.create",
      settings: { projectId: PROJECT, title },
    },
    {
      id: "mark",
      type: "task.set_field",
      settings: {
        ...{ task: "follow.task", field: `customFields.${select}`, value },
      },
    },
    {
      id: "way",
      type: "flow.switch",
      settings: {
        data: `start.task.customFields.${select}`,
        cases: [{ outlet: "a", values: [value] }],
      },
    },
    {
      id: "wait",
      type: "flow.wait",
      settings: { time: { data: `start.task.customFields.${text}` } },
    },
  ],
  connections: [
    { from: "start", outlet: "next", to: "check" },
    { from: "check", outlet: "met", to: "follow" },
    { from: "follow", outlet: "next", to: "mark" },
  ],
});

describe("a rule in a template", () => {
  it("stays unless it counts for certain people, days or a webhook", () => {
    for (const kept of [
      rule(nobody),
      rule({ type: "set_field", field: "assignee", value: null }),
      rule({ type: "set_field", field: "priority", value: "high" }),
      rule({ type: "create_task", projectId: PROJECT, title: "{Name}" }),
      rule(nobody, { type: "task.field_changed", field: "assignee" }),
      rule(nobody, {
        ...{ type: "task.field_changed", value: null },
        field: `customFields.${FIELD.date}`,
      }),
    ]) {
      expect(carriedRule(kept), JSON.stringify(kept)).toEqual(kept);
    }
    for (const personal of [
      rule({ type: "notify", accountId: PERSON }),
      rule({ type: "call_webhook", webhookId: PERSON }),
      rule({ type: "set_field", field: "assignee", value: PERSON }),
      rule({
        ...{ type: "set_field", value: "2026-01-01" },
        field: `customFields.${FIELD.date}`,
      }),
      rule(nobody, {
        ...{ type: "task.field_changed", field: "assignee", value: PERSON },
      }),
    ]) {
      expect(carriedRule(personal), JSON.stringify(personal)).toBeNull();
    }
  });

  it("names the entries and fields of today or goes", () => {
    const old = rule(
      { type: "set_field", field: "labels", value: [LABEL] },
      {
        ...{ type: "task.field_changed", value: OPTION },
        field: `customFields.${FIELD.select}`,
      },
    );
    expect(carriedRule(old)).toEqual(
      rule(
        { type: "set_field", field: "labels", value: [NEW_LABEL] },
        {
          ...{ type: "task.field_changed", value: NEW_OPTION },
          field: `customFields.${NEW.select}`,
        },
      ),
    );
    expect(carriedRule(old, new Map([[LABEL, NEW_LABEL]]))).toBeNull();
    const status = { type: "task.status_changed", value: PERSON };
    expect(carriedRule(rule(nobody, status))).toBeNull();
  });

  it("names the tables, fields and entries of a base", () => {
    const onText = (value: unknown) => ({
      ...{ type: "entry.field_changed", tableId: TABLE },
      ...{ fieldId: FIELD.text, comparison: "eq", value },
    });
    const notify = (fieldId: string) => ({ type: "notify", fieldId });
    // A text that looks like an id or a day is none.
    for (const value of ["2026-01-01", PERSON]) {
      expect(carriedRule(rule(notify(FIELD.person), onText(value)))).toEqual(
        rule(notify(FIELD.person), {
          ...onText(value),
          ...{ tableId: NEW.table, fieldId: NEW.text },
        }),
      );
    }
    const link = (value: string) =>
      rule(
        { type: "set_field", fieldId: LINK, value: [value] },
        { type: "entry.created", tableId: TABLE },
      );
    expect(carriedRule(link(TAKEN))).not.toBeNull();
    expect(carriedRule(link(id(43)))).toBeNull();
    const elsewhere = { type: "entry.created", tableId: id(44) };
    expect(carriedRule(rule(notify(FIELD.text), elsewhere))).toBeNull();
  });
});

describe("a workflow of several steps in a template", () => {
  const old = { status: LABEL, title: "{{start.task.title}}", value: OPTION };

  it("has other ids in paths, conditions, cases, texts and values", () => {
    const given = {
      ...old,
      title: `{{ start.task.customFields.${FIELD.text} }} in ${LABEL}`,
    };
    expect(carry(several(given))).toEqual(
      several(
        {
          ...{ status: NEW_LABEL, value: NEW_OPTION },
          // Only data is a name.
          title: `{{start.task.customFields.${NEW.text}}} in ${LABEL}`,
        },
        NEW.select,
        NEW.text,
      ),
    );
  });

  it("goes with anything that has no other id, and with what nobody knows", () => {
    const without = (...gone: string[]) =>
      new Map(Array.from(ids).filter(([it]) => !gone.includes(it)));
    for (const gone of [LABEL, OPTION, FIELD.select, FIELD.text]) {
      expect(carry(several(old), without(gone)), gone).toBeNull();
    }
    const add = (type: string, settings: Workflow["steps"][0]["settings"]) => {
      const workflow = several(old);
      workflow.steps.push({ id: "more", type, settings });
      return carry(workflow);
    };
    const when = (data: string, value: unknown) => ({
      conditions: [{ data, comparison: "eq", values: [value] }],
    });
    for (const fixed of [
      add("flow.if", when("start.task.assignee", PERSON)),
      add("flow.if", when("start.task.deadline", "2026-01-01")),
      add("flow.if", when("start.day", "2026-01-01")),
      add("flow.if", when(`start.task.customFields.${FIELD.person}`, PERSON)),
      add("chat.post", { channelId: PERSON }),
      add("task.create", { projectId: PROJECT, other: PERSON }),
    ]) {
      expect(fixed).toBeNull();
    }
    // Unfinished, but it names nothing.
    for (const open of [
      add("chat.post", { text: "Hallo" }),
      add("task.create", {}),
      add("flow.if", when("start.task.assignee", null)),
    ]) {
      expect(open).not.toBeNull();
    }
  });

  it("is judged apart from its draft, and each loss is told", () => {
    const good = several(old);
    const bad = workflowOfRule(rule({ type: "notify", accountId: PERSON }));
    const both = (
      published: Workflow | null,
      draft: Workflow | null,
      more: object = {},
    ) => {
      const omitted: Omitted[] = [];
      const given = { name: "", published, draft, ...more };
      const kept = carryBoth(given, (one) => carry(one), omitted);
      return [!!kept?.published, !!kept?.draft, ...omitted];
    };
    const lostRule = { kind: "rule", name: "task.created, notify" };
    const lostDraft = { kind: "workflow_draft", name: "" };
    expect(both(good, good)).toEqual([true, true]);
    expect(both(bad, good)).toEqual([false, true, lostRule]);
    expect(both(good, bad)).toEqual([true, false, lostDraft]);
    expect(both(bad, null)).toEqual([false, false, lostRule]);
    expect(both(bad, null, { name: "Nachfassen" })).toEqual([
      ...[false, false],
      { kind: "workflow", name: "Nachfassen" },
    ]);
    const hides = { published: false, draft: true };
    expect(both(good, good, { hides })).toEqual([true, false, lostDraft]);

    const workflow = { name: "", published: bad, draft: good };
    expect(lostWorkflow(workflow, { id: "x", isPublished: true })).toEqual([]);
    expect(lostWorkflow(workflow, { id: "x", isPublished: false })).toEqual([
      lostRule,
    ]);
    expect(lostWorkflow(workflow, { id: null, isPublished: false })).toEqual([
      ...[lostRule, lostDraft],
    ]);
  });
});
