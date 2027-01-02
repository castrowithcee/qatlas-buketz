import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "@/lib/catalogs";
import { presetsOf } from "./presets";
import { checkedStatusOf, entriesFor } from "./task-lists";
import { controlsOf, valuesOf, type FormSource } from "./values";
import type { ViewSource } from "./view-options";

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
