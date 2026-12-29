import { expect, it } from "vitest";
import { choiceOptions } from "./detail/value-form";
import { agentEntry, controlsOf } from "./values";

const account = { id: "u", name: "Martina" };

it("opens the field with an offered agent alone and groups it apart from own ones", () => {
  const offered = agentEntry({
    id: "w",
    name: "Martina",
    account,
    workspace: true,
    selectable: true,
  });
  const own = agentEntry({
    id: "o",
    name: "Helfer",
    account,
    selectable: true,
  });
  const source = {
    task: null,
    statuses: [],
    types: [],
    labels: [],
    people: [],
    peopleAt: { placeIds: [] },
    fields: [],
  };
  const [control] = controlsOf({ ...source, agents: [offered] }).filter(
    ({ name }) => name === "agent",
  );
  expect(control).toBeDefined();
  expect(
    choiceOptions({ ...control!, agents: [offered, own] }, []).map(
      ({ name, group }) => [name, group],
    ),
  ).toEqual([
    ["Helfer", "Deine Agents"],
    ["Martina", "In diesem Projekt freigegeben"],
    ["Agent anlegen", undefined],
  ]);
});
