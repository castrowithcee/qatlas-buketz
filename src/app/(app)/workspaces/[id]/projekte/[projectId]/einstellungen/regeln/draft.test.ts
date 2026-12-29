import { describe, expect, it } from "vitest";
import {
  draftOf,
  EMPTIED,
  ruleOf,
  type Draft,
  type RuleChoices,
} from "./draft";
import { ruleFields } from "./sentence";

const choices: RuleChoices = {
  fields: ruleFields({
    statuses: [{ id: "s", name: "Offen" }],
    types: [],
    labels: [{ id: "l", name: "Eilt" }],
    people: [],
    peopleAt: { placeIds: [] },
    custom: [
      {
        fieldId: "n",
        name: "Summe",
        type: "number",
        archived: false,
        options: [],
      },
      {
        fieldId: "old",
        name: "Alt",
        type: "text",
        archived: true,
        options: [],
      },
    ],
  }),
  projects: [{ id: "p", name: "P" }],
  people: [{ id: "a", name: "Anna" }],
  peopleScope: { kind: "viewers", at: { placeIds: [] } },
  webhooks: [],
};
const build = (change: Partial<Draft>) =>
  ruleOf({ ...draftOf(choices, "p"), ...change }, choices.fields);

describe("ruleOf", () => {
  it("counts every status and notifies who is responsible at first", () => {
    expect(build({})).toEqual({
      trigger: { type: "task.status_changed" },
      action: { type: "notify", accountId: null },
    });
  });

  it("reads trigger values by their field", () => {
    expect(
      build({
        on: "task.field_changed",
        watched: "customFields.n",
        when: { "customFields.n": "3" },
      }),
    ).toMatchObject({ trigger: { field: "customFields.n", value: 3 } });
    expect(
      build({
        on: "task.field_changed",
        watched: "labels",
        when: { labels: "l" },
      }),
    ).toMatchObject({ trigger: { value: "l" } });
    expect(
      build({
        on: "task.field_changed",
        watched: "deadline",
        when: { deadline: EMPTIED },
      }),
    ).toMatchObject({ trigger: { value: null } });
  });

  it("starts a required value with the first one and empties what can be", () => {
    expect(build({ then: "set_field" })).toMatchObject({
      action: { field: "status", value: "s" },
    });
    expect(build({ then: "set_field", target: "labels" })).toMatchObject({
      action: { value: [] },
    });
  });

  it("names what is missing", () => {
    expect(build({ then: "create_task", title: "{Wer}" })).toContain("{Name}");
    expect(build({ then: "call_webhook" })).toBe("Wähle einen Webhook.");
    expect(build({ then: "set_field", target: "" })).toContain(
      "Wähle das Feld",
    );
  });
});

describe("draftOf", () => {
  it("asks anew for what is hidden or gone", () => {
    const draft = draftOf(choices, "p", {
      trigger: { type: "task.field_changed", field: "customFields.old" },
      action: { type: "create_task", projectId: null, title: "T" },
    });
    expect(draft).toMatchObject({ watched: "", projectId: "", title: "T" });
    expect(
      draftOf(choices, "p", {
        trigger: { type: "task.created" },
        action: { type: "notify", accountId: "gone" },
      }).accountId,
    ).toBe("");
  });

  it("keeps the input of another action while switching", () => {
    const draft = draftOf(choices, "p", {
      trigger: { type: "task.created" },
      action: { type: "set_field", field: "priority", value: "high" },
    });
    expect(
      ruleOf({ ...draft, then: "set_field" }, choices.fields),
    ).toMatchObject({ action: { value: "high" } });
  });
});
