import { describe, expect, it } from "vitest";
import { WORKFLOW_DIRECTORY } from "@/lib/workflows/areas";
import { checkForPublishing } from "@/lib/workflows/publishing";
import { readWorkflow, type Workflow } from "@/lib/workflows/schema";
import {
  BASE_ACTIONS,
  BASE_RULES,
  BASE_TRIGGERS,
  PROJECT_ACTIONS,
  PROJECT_RULES,
  PROJECT_TRIGGERS,
  SAMPLE_IDS,
} from "./integration/rule-samples";
import {
  ruleOfWorkflow,
  workflowOfRule,
  type AnyRule,
  type BaseRule,
} from "@/lib/automations/as-workflow";
import { BASE_TRIGGER_TYPES } from "@/lib/automations/base-rules";
import {
  ACTION_TYPES,
  SETTABLE_FIELDS,
  TRIGGER_FIELDS,
  TRIGGER_TYPES,
} from "@/lib/automations/rules";

const [A, B] = SAMPLE_IDS;
const at = { tableId: A, fieldId: B };
const isHidden = ({ action }: AnyRule) =>
  ("projectId" in action && action.projectId === null) ||
  ("webhookId" in action && action.webhookId === null);

describe("a rule as a workflow", () => {
  it("is tested in every kind that there is", () => {
    const types = (list: { type: string }[]) =>
      [...new Set(list.map(({ type }) => type))].sort();
    expect(types(PROJECT_TRIGGERS)).toEqual([...TRIGGER_TYPES].sort());
    expect(types(BASE_TRIGGERS)).toEqual([...BASE_TRIGGER_TYPES].sort());
    for (const actions of [PROJECT_ACTIONS, BASE_ACTIONS]) {
      expect(types(actions)).toEqual([...ACTION_TYPES].sort());
    }
  });

  it.each([
    ["project", PROJECT_RULES],
    ["base", BASE_RULES],
  ] as const)("of a %s comes back as it was", (place, rules) => {
    for (const rule of rules) {
      const workflow = workflowOfRule(rule);
      const read = readWorkflow(JSON.parse(JSON.stringify(workflow)));
      expect(read, JSON.stringify(rule)).toEqual({ ok: true, workflow });
      expect(ruleOfWorkflow(workflow)).toEqual(rule);
      expect(
        checkForPublishing(workflow, place).map(({ code }) => code),
        JSON.stringify(rule),
      ).toEqual(isHidden(rule) ? ["missing_setting"] : []);
    }
  });

  it("keeps the ids and positions of a workflow that it changes", () => {
    const rule = BASE_RULES[0]!;
    const like = workflowOfRule(rule);
    like.steps[0]!.id = like.connections[0]!.from = "start";
    like.steps[1]!.position = { x: 5, y: 5 };
    for (const other of BASE_RULES) {
      const workflow = workflowOfRule(other, like);
      expect(workflow.steps.map(({ id, position }) => [id, position])).toEqual([
        ["start", undefined],
        ["action", { x: 5, y: 5 }],
      ]);
      expect(ruleOfWorkflow(workflow)).toEqual(other);
    }
  });

  it("names its data as later steps do", () => {
    expect(
      workflowOfRule({
        trigger: { type: "entry.button_pressed", ...at },
        action: { type: "create_task", projectId: A, title: "{Name} prüfen" },
      }),
    ).toEqual({
      version: 1,
      steps: [
        { id: "trigger", type: "entry.button_pressed", settings: at },
        {
          id: "action",
          type: "task.create",
          settings: { projectId: A, title: "{{trigger.entry.name}} prüfen" },
        },
      ],
      connections: [{ from: "trigger", outlet: "next", to: "action" }],
    });
  });
});

describe("a workflow as a rule", () => {
  const rule: BaseRule = {
    trigger: { type: "entry.created", tableId: A },
    action: { type: "set_field", fieldId: B, value: 1 },
  };
  const changed = (change: (workflow: Workflow) => void) => {
    const workflow = workflowOfRule(rule);
    change(workflow);
    return ruleOfWorkflow(workflow);
  };

  it("does not depend on ids and positions", () => {
    expect(
      changed(({ steps: [trigger, action], connections: [way] }) => {
        trigger!.id = way!.from = "start";
        action!.settings.entry = "start.entry";
        action!.position = { x: 5, y: 5 };
      }),
    ).toEqual(rule);
  });

  it("is none when it does more or something else", () => {
    const action = (type: string, settings: object) =>
      changed(({ steps }) => {
        steps[1]!.type = type;
        steps[1]!.settings = { ...settings };
      });
    expect(action("entry.set_field", rule.action)).toBeNull();
    const value = { data: "trigger.entry.name" };
    const entry = "trigger.entry";
    expect(action("entry.set_field", { entry, fieldId: B, value })).toBeNull();
    expect(action("task.set_field", { task: "trigger.entry" })).toBeNull();
    expect(action("flow.wait", {})).toBeNull();
    for (const title of [
      // A rule would put the name in there.
      "{Name}",
      "{{trigger.entry.values.x}}",
      "{{other.entry.name}}",
    ]) {
      expect(action("task.create", { projectId: A, title })).toBeNull();
    }
    expect(
      action("task.create", { projectId: A, title: "{{ trigger.day }}" }),
    ).toMatchObject({ action: { title: "{Datum}" } });
    expect(changed(({ connections }) => connections.pop())).toBeNull();
    expect(
      changed(({ steps }) => steps.push({ ...steps[1]!, id: "more" })),
    ).toBeNull();
  });
});

describe("the directory", () => {
  it("has every trigger and field of a rule", () => {
    for (const type of [...TRIGGER_TYPES, ...BASE_TRIGGER_TYPES]) {
      expect(WORKFLOW_DIRECTORY.step(type)?.kind, type).toBe("trigger");
    }
    const fields = WORKFLOW_DIRECTORY.object("task")?.fields.map(
      ({ name }) => name,
    );
    expect(fields?.sort()).toEqual(
      [...new Set([...TRIGGER_FIELDS, ...SETTABLE_FIELDS])].sort(),
    );
  });
});
