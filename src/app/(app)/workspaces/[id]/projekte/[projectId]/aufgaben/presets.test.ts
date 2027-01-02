import { describe, expect, it } from "vitest";
import type { Person } from "@/lib/tasks";
import { presetsOf } from "./presets";
import type { ViewSource } from "./view-options";

const entry = (id: string, active = true) => ({
  id,
  name: id,
  color: "gray" as const,
  icon: null,
  active,
  version: 1,
});
const field = (
  fieldId: string,
  type: ViewSource["fields"][number]["type"],
  options: ViewSource["fields"][number]["options"] = [],
  archived = false,
) => ({
  fieldId,
  name: fieldId,
  description: "",
  type,
  options,
  archived,
});
const source: ViewSource = {
  me: "me",
  statuses: [
    { ...entry("open"), category: "open" },
    { ...entry("doing"), category: "open" },
    { ...entry("old", false), category: "open" },
  ],
  types: [entry("bug")],
  labels: [entry("gone", false), entry("ui")],
  sections: [{ id: "start", name: "Start" }],
  peopleScope: { kind: "search_filter" },
  people: [
    { id: "me", name: "Ada" },
    { id: "reader", name: "Bo" },
    { id: "former", name: "Cy" },
  ],
  fields: [
    field("select", "single_select", [entry("a", false), entry("b")]),
    field("check", "checkbox"),
    field("who", "person"),
    field("number", "number"),
    field("text", "text"),
    field("past", "text", [], true),
  ],
};
const people: Person[] = [
  { id: "me", name: "Ada", assignable: true },
  { id: "reader", name: "Bo", assignable: false },
];
const of = (
  filters: Record<string, string[]>,
  group = "keine",
  value?: string | boolean | null,
) => presetsOf({ group, filters }, source, people, value);

describe("the values of a new task", () => {
  it("come from the group, whatever the filter of the same name says", () => {
    expect(of({}, "abschnitt", "start")).toEqual({ section: "start" });
    expect(of({ status: ["open"] }, "status", "doing")).toEqual({
      status: "doing",
    });
    expect(of({}, "zustaendig", "me")).toEqual({ assignee: "me" });
    expect(of({}, "prioritaet", "high")).toEqual({ priority: "high" });
    expect(of({}, "typ", "bug")).toEqual({ type: "bug" });
    expect(of({}, "feld.check", false)).toEqual({ "field.check": "false" });
    // The group without a value stays without one.
    expect(
      of({ zustaendig: ["ich"], prioritaet: ["low"] }, "zustaendig", null),
    ).toEqual({ priority: "low" });
  });

  it("are none in a group that takes no new task", () => {
    expect(of({}, "status", "old")).toBeNull();
    expect(of({}, "zustaendig", "former")).toBeNull();
    expect(of({}, "feld.select", "a")).toBeNull();
  });

  it("come from the filter as its first value in the order of the menu", () => {
    expect(
      of({
        status: ["doing", "open"],
        prioritaet: ["urgent", "high"],
        zustaendig: ["ich"],
        etikett: ["ui"],
        meilenstein: ["ja"],
        "feld.select": ["b"],
        "feld.check": ["nein"],
        "feld.who": ["ich"],
        "feld.number": ["1.5"],
        "feld.text": ["ACME"],
      }),
    ).toEqual({
      status: "open",
      priority: "high",
      assignee: "me",
      labels: "ui",
      milestone: "true",
      "field.select": "b",
      "field.check": "false",
      "field.who": "me",
      "field.number": "1.5",
      "field.text": "ACME",
    });
  });

  it("leave out what a task cannot get, and what is no value of it", () => {
    expect(
      of({
        status: ["old"],
        zustaendig: ["reader"],
        etikett: ["gone", "ui"],
        typ: ["ohne"],
        zeige: ["erledigt"],
        deadline: ["2027-01-01"],
        blockiert: ["ja"],
        "feld.past": ["x"],
      }),
    ).toEqual({ labels: "ui" });
    expect(of({ zustaendig: ["niemand", "ich"] })).toEqual({ assignee: "me" });
  });
});
