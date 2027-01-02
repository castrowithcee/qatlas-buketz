import { describe, expect, it } from "vitest";
import {
  changeDecisions,
  resolveMapping,
  type MappedTask,
  type MappingDecision,
  type Targets,
} from "./mapping";

const option = (id: string, name: string) => ({ id, name });
const targets: Targets = {
  status: [option("s1", "Offen"), option("s2", "In Arbeit")],
  type: [option("t1", "Bug")],
  label: [option("l1", "Web"), option("l2", "web"), option("l3", "Doppelt")],
  person: [option("p1", "Mia"), option("p2", "Mia"), option("p3", "Ben")],
  field: [
    {
      ...option("f1", "Größe"),
      type: "single_select",
      options: [option("o1", "Klein"), option("o2", "Groß")],
    },
    {
      ...option("f2", "Kanal"),
      type: "multi_select",
      options: [option("o3", "Klein")],
    },
    { ...option("f3", "Prüfer"), type: "person", options: [] },
    { ...option("f4", "Notiz"), type: "text", options: [] },
  ],
};
const tasks: MappedTask[] = [
  {
    status: "offen",
    type: "Epic",
    labels: ["web", "WEB", "Web"],
    assignee: "Mia",
    customFields: [
      { name: "größe", value: "Klein" },
      { name: "Prüfer", value: "Ben" },
      { name: "Notiz", value: "Klein" },
      { name: "Fremd", value: "x" },
    ],
  },
  { status: "offen", type: null, assignee: null, labels: [] },
];
const decision = (
  kind: MappingDecision["kind"],
  source: string,
  target: string | null,
  field: string | null = null,
): MappingDecision => ({ kind, field, source, target });
const shown = (decisions: MappingDecision[] = [], of = tasks) =>
  resolveMapping(of, decisions, targets).map(
    ({ kind, field, source, target, decided }) =>
      `${kind} ${field === null ? "" : `${field}/`}${source} ${target}${decided ? " decided" : ""}`,
  );

describe("the mapping", () => {
  it("names each value once and suggests the only one of the same name", () => {
    expect(shown()).toEqual([
      "status offen s1",
      "type Epic null",
      // The case decides where there are several.
      "label WEB null",
      "label Web l1",
      "label web l2",
      "field Fremd null",
      "field Notiz f4",
      "field Prüfer f3",
      "field größe f1",
      "option größe/Klein o1",
      "person Ben p3",
      // Two accounts of that name.
      "person Mia null",
    ]);
  });

  it("follows the decisions, null and a target that is gone included", () => {
    expect(
      shown([
        decision("status", "offen", null),
        decision("type", "Epic", "gone"),
        decision("field", "größe", "f2"),
      ]),
    ).toEqual(
      expect.arrayContaining([
        "status offen null decided",
        "type Epic null decided",
        "field größe f2 decided",
        "option größe/Klein o3",
      ]),
    );
  });

  it("gives a field to one field of the source only", () => {
    const of: MappedTask[] = [
      {
        customFields: ["notiz", "Notiz", "Text"].map((name) => ({
          name,
          value: "a",
        })),
      },
    ];
    expect(shown([], of)).toEqual([
      "field Notiz f4",
      "field Text null",
      "field notiz null",
    ]);
    expect(shown([decision("field", "Text", "f4")], of)).toEqual([
      "field Notiz null",
      "field Text f4 decided",
      "field notiz null",
    ]);
  });
});

describe("deciding", () => {
  const change = (
    entries: MappingDecision[],
    current: MappingDecision[] = [],
  ) => changeDecisions(tasks, current, entries, targets);

  it("replaces what is named and keeps the rest", () => {
    const kept = decision("status", "offen", "s2");
    expect(
      change(
        [decision("type", "Epic", null)],
        [kept, decision("type", "Epic", "t1")],
      ),
    ).toEqual({
      status: "ok",
      decisions: [kept, decision("type", "Epic", null)],
    });
  });

  it("ends the decisions about the options of a field that moves", () => {
    const current = [
      decision("field", "größe", "f1"),
      decision("option", "Klein", "o2", "größe"),
    ];
    const moved = decision("field", "größe", "f2");
    expect(change([moved], current)).toMatchObject({ decisions: [moved] });
    expect(change([current[0]!], current)).toMatchObject({
      decisions: expect.arrayContaining([current[1]]),
    });
    const both = [moved, decision("option", "Klein", "o3", "größe")];
    expect(change(both, current)).toMatchObject({ decisions: both });
  });

  it("refuses what is not there, without repeating it", () => {
    for (const [entries, field] of [
      [[decision("status", "geheim", "s1")], "entries.0.source"],
      [[decision("status", "offen", "t1")], "entries.0.target"],
      [
        [decision("type", "Epic", null), decision("type", "Epic", "t1")],
        "entries.1.source",
      ],
      // The option of another field.
      [[decision("option", "Klein", "o3", "größe")], "entries.0.target"],
      [[decision("option", "Klein", "o1", "Notiz")], "entries.0.source"],
      [[decision("option", "Klein", "o1")], "entries.0.source"],
    ] as const) {
      const result = change([...entries]);
      expect(result).toMatchObject({ status: "invalid", field });
      expect(JSON.stringify(result)).not.toMatch(/geheim|Klein|Epic/);
    }
    expect(
      change(
        [decision("field", "Fremd", "f1")],
        [decision("field", "größe", "f1")],
      ),
    ).toMatchObject({
      field: "entries.0.target",
      message: "Another field is mapped to it already.",
    });
  });

  it("names what can be chosen in place of an entry of another list", () => {
    const unlisted = [option("s9", "Idee"), option("t9", "Kampagne")];
    const messageOf = (target: string) =>
      changeDecisions(tasks, [], [decision("status", "offen", target)], {
        ...targets,
        unlisted,
      });
    expect(messageOf("s9")).toMatchObject({
      field: "entries.0.target",
      message:
        "Not in the list of statuses that applies here. Choose one of: Offen (s1), In Arbeit (s2).",
    });
    expect(messageOf("s8")).toMatchObject({
      message: "Not an active status of the workspace.",
    });
  });
});
