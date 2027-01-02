import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "@/lib/catalogs";
import { presetsOf } from "./presets";
import {
  checkedStatusOf,
  columnsOf,
  entriesFor,
  inStages,
  joinNamed,
  saysStatus,
  statusFor,
  statusForCategory,
} from "./task-lists";
import { controlsOf, valuesOf, type FormSource } from "./values";
import { filterGroups, type ViewSource } from "./view-options";

const status = (
  listId: string,
  id: string,
  category: CatalogEntry["category"],
) => ({
  id,
  name: id,
  active: true,
  version: 1,
  category,
  isDefaultDone: category === "done",
  listId,
});
const type = (listId: string, id: string) => ({
  id,
  name: id,
  active: true,
  version: 1,
  listId,
});
const statuses = [
  status("sales", "lead", "open"),
  status("sales", "won", "done"),
  status("marketing", "idea", "open"),
  status("marketing", "live", "done"),
];
const types = [type("s-types", "call"), type("m-types", "post")];
const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);

const form: FormSource = {
  task: null,
  statuses,
  types,
  lists: { status: "marketing", type: "m-types" },
  labels: [],
  people: [],
  peopleAt: { placeIds: [] },
  fields: [],
};
const chosen = (source: FormSource, name: string) =>
  ids(controlsOf(source).find((one) => one.name === name)!.choices!);

describe("the statuses and types of a task", () => {
  it("are those of its own lists, also without a type", () => {
    const own = entriesFor(
      { statuses, types },
      { status: "lead", type: null, typeList: "s-types" },
    );
    expect([ids(own.statuses), ids(own.types)]).toEqual([
      ["lead", "won"],
      ["call"],
    ]);
    // Without the list of an empty type none is offered, rather than one of another list.
    expect(
      entriesFor({ statuses, types }, { status: "lead", type: null }).types,
    ).toEqual([]);
  });

  it("check off and open again within the list", () => {
    const next = (id: string, statusCategory: "open" | "done") =>
      checkedStatusOf(statuses, { status: id, statusCategory })?.id;
    expect([next("idea", "open"), next("live", "done")]).toEqual([
      "live",
      "idea",
    ]);
  });

  it("are those of the project for a new one", () => {
    expect(chosen(form, "status")).toEqual(["idea", "live"]);
    expect(chosen(form, "type")).toEqual(["post"]);
    expect(valuesOf(form, controlsOf(form)).status).toEqual(["idea"]);
    const source = { ...form, sections: [] } as unknown as ViewSource;
    const preset = (id: string) =>
      presetsOf({ group: "status", filters: {} }, source, [], id);
    expect(preset("lead")).toBeNull();
    expect(preset("idea")).toEqual({ status: "idea" });
  });
});

describe("statuses of several lists side by side", () => {
  const of = (
    listId: string,
    name: string,
    category: CatalogEntry["category"] = "open",
    active = true,
  ) => ({ ...status(listId, `${listId}-${name}`, category), name, active });
  const a = [
    of("a", "Open"),
    of("a", "Doing"),
    of("a", "Gone", "open", false),
    of("a", "Done", "done"),
  ];
  const b = [
    of("b", "Lead"),
    of("b", "Doing"),
    of("b", "Gone"),
    of("b", "Won", "done"),
    of("b", "Lost", "discarded"),
  ];
  const both = [...a, ...b];
  const shape = (joined: { name: string; ids: string[] }[]) =>
    joined.map(({ name, ids }) => [name, ...ids]);

  it("fall into the columns of a project, each into exactly one", () => {
    const columns = columnsOf(both, "a");
    expect(shape(columns)).toEqual([
      ["Open", "a-Open", "b-Lead", "b-Gone"],
      ["Doing", "a-Doing", "b-Doing"],
      // A deactivated status takes nothing in.
      ["Gone", "a-Gone"],
      // Without a discarded status such a one is done.
      ["Done", "a-Done", "b-Won", "b-Lost"],
    ]);
    expect(columns.flatMap(({ ids }) => ids).sort()).toEqual(ids(both).sort());
    // Without the list of the project none is lost either.
    expect(columnsOf(b, "a")).toHaveLength(b.length);
  });

  it("are one where name and category are the same, and active while one is", () => {
    expect(shape(joinNamed(both, "b")).slice(0, 4)).toEqual([
      ["Lead", "b-Lead"],
      ["Doing", "b-Doing", "a-Doing"],
      ["Gone", "b-Gone", "a-Gone"],
      ["Won", "b-Won"],
    ]);
    const gone = joinNamed(both).find(({ name }) => name === "Gone")!;
    // The one that can be chosen stands for both.
    expect(gone).toMatchObject({ id: "b-Gone", active: true });
    // In the project it is its own, whatever that is.
    expect(
      joinNamed(both, "a").find(({ name }) => name === "Gone"),
    ).toMatchObject({ id: "a-Gone", active: true });
    // Two of a name in one list stay apart, and so does another category.
    const twice = [of("a", "Same"), { ...of("a", "Same"), id: "second" }];
    expect(joinNamed([...twice, of("b", "Same", "done")])).toHaveLength(3);
  });

  it("stand by category and then by their place, one list as it is", () => {
    const names = (statuses: typeof a) =>
      inStages(joinNamed(statuses), statuses).map(({ name }) => name);
    expect(names(both)).toEqual([
      ...["Open", "Lead", "Doing", "Gone"],
      ...["Done", "Won", "Lost"],
    ]);
    expect(names([...a].reverse())).toEqual(["Done", "Gone", "Doing", "Open"]);
  });

  it("become what stands for the column in the list of the task", () => {
    const to = (from: string, column: string) =>
      statusFor(both, from, column)?.id;
    expect(to("b-Lead", "a-Doing")).toBe("b-Doing");
    expect(to("b-Doing", "a-Open")).toBe("b-Lead");
    expect(to("b-Doing", "a-Done")).toBe("b-Won");
    expect(to("a-Open", "b-Lost")).toBe("a-Done");
    expect(to("a-Open", "a-Doing")).toBe("a-Doing");
  });

  it("are said by the heading only under the same name and category", () => {
    expect(saysStatus(both, "a-Doing", "b-Doing")).toBe(true);
    expect(saysStatus(both, "a-Open", "b-Lead")).toBe(false);
    expect(saysStatus(both, "unknown", "unknown")).toBe(true);
  });
});

describe("statusForCategory", () => {
  const statuses = [
    status("a", "a-open", "open"),
    { ...status("a", "a-won", "done"), isDefaultDone: false },
    status("a", "a-done", "done"),
    status("b", "b-open", "open"),
    { ...status("b", "b-dropped", "discarded"), active: false },
  ];

  it("takes the one for done and else the first active one of the own list", () => {
    expect(statusForCategory(statuses, "a-open", "done")?.id).toBe("a-done");
    expect(statusForCategory(statuses, "a-done", "open")?.id).toBe("a-open");
  });

  it("finds none where the own list has no active one", () => {
    expect(statusForCategory(statuses, "b-open", "done")).toBeUndefined();
    expect(statusForCategory(statuses, "b-open", "discarded")).toBeUndefined();
  });
});

describe("the filter by status over several lists", () => {
  const named = (listId: string, id: string, name: string) => ({
    ...status(listId, id, "open"),
    name,
  });
  const options = (statuses: ReturnType<typeof named>[]) =>
    filterGroups({
      acrossProjects: true,
      statuses,
      statusLists: [
        { id: "a", name: "Standard" },
        { id: "b", name: "Sales" },
      ],
      types: [],
      labels: [],
      sections: [],
      people: [],
      fields: [],
      projects: [],
    } as unknown as ViewSource)
      .find(({ id }) => id === "status")!
      .options.map(({ id, group }) => [id, group]);

  it("names the lists an option stands for, and none with a single list", () => {
    expect(
      options([
        named("a", "a1", "Offen"),
        named("a", "a2", "Arbeit"),
        named("b", "b1", "Offen"),
        named("b", "b2", "Lead"),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["a1", "Standard, Sales"],
        ["a2", "Standard"],
        ["b2", "Sales"],
      ]),
    );
    expect(options([named("a", "a1", "Offen")])).toEqual([["a1", undefined]]);
  });
});
