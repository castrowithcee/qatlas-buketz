import { describe, expect, it } from "vitest";
import { presetsOf } from "./presets";
import type { ViewSource } from "./view-options";
import { agentEntry, controlsOf, type FormSource } from "./values";

const helper = {
  id: "a1",
  name: "Helfer",
  account: { id: "u1", name: "Nora" },
};
const source = (more: Partial<FormSource> = {}): FormSource => ({
  task: null,
  statuses: [],
  types: [],
  labels: [],
  people: [],
  peopleAt: { placeIds: ["p"] },
  fields: [],
  ...more,
});
const task = { agent: helper } as unknown as FormSource["task"];
const agentOf = (from: FormSource) =>
  controlsOf(from).find(({ name }) => name === "agent");

describe("the control of the agent", () => {
  it("is missing while there is nothing to choose and nothing entered", () => {
    expect(agentOf(source())).toBeUndefined();
    const named = [agentEntry(helper)];
    expect(agentOf(source({ agents: named }))).toBeUndefined();
  });

  it("offers the own ones right after the assignee", () => {
    const agents = [agentEntry({ ...helper, selectable: true })];
    const names = controlsOf(source({ agents })).map(({ name }) => name);
    expect(names[names.indexOf("assignee") + 1]).toBe("agent");
  });

  it("keeps the entered one of somebody else", () => {
    expect(agentOf(source({ task }))?.agents).toMatchObject([
      { id: "a1", selectable: false, name: "Helfer (Nora)" },
    ]);
  });
});

describe("a new task in a group by agent", () => {
  const preset = (selectable: boolean) =>
    presetsOf(
      { group: "agent", filters: {} },
      {
        agents: [agentEntry({ ...helper, selectable })],
        fields: [],
      } as unknown as ViewSource,
      [],
      "a1",
    );

  it("gets only an agent that can be chosen", () => {
    expect(preset(true)).toEqual({ agent: "a1" });
    expect(preset(false)).toBeNull();
  });
});
