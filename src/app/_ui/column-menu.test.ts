import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEW,
  displayChoices,
  type ViewSource,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import {
  DEFAULT_PROJECT_VIEW,
  projectDisplay,
} from "@/app/(app)/workspaces/[id]/projekte/view-options";
import { FIELD_TYPES } from "@/lib/fields/value";
import { afterColumnItem, columnItems } from "./column-menu";
import type { DisplayOptions } from "./display-options";

const source: ViewSource = {
  me: "me",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  peopleScope: { kind: "search_filter" },
  people: [],
  fields: FIELD_TYPES.map((type) => ({
    fieldId: type,
    name: type,
    description: "",
    type,
    archived: false,
    options: [],
  })),
};
const tasks = displayChoices(source);
const idsOf = (
  column: string,
  options: DisplayOptions = DEFAULT_VIEW,
  isField = false,
) => columnItems(tasks, options, column, isField).map(({ id }) => id);
const MOVES = ["left", "right", "hide"];

describe("the items of a column", () => {
  it("are only what the column can do", () => {
    expect(idsOf("status")).toEqual(["filter", "group", ...MOVES]);
    expect(idsOf("deadline")).toEqual(["up", "down", "filter", ...MOVES]);
    expect(idsOf("termin")).toEqual(MOVES);
    // Nothing sorts by the title, and the first column stays where it is.
    expect(idsOf("titel")).toEqual([]);
    expect(
      columnItems(
        projectDisplay({
          me: "me",
          statuses: [],
          peopleScope: { kind: "search_filter" },
          people: [],
          groups: [],
          fields: [],
        }),
        DEFAULT_PROJECT_VIEW,
        "name",
        false,
      ).map(({ id }) => id),
    ).toEqual(["up", "down"]);
  });

  it.each(FIELD_TYPES)("sort and filter by a field of type %s", (type) => {
    const groups = ["single_select", "person", "checkbox"].includes(type);
    const items = ["up", "down", "filter", ...(groups ? ["group"] : [])];
    expect(idsOf(`feld.${type}`)).toEqual([...items, ...MOVES]);
    expect(idsOf(`feld.${type}`, DEFAULT_VIEW, true)).toEqual([
      ...items,
      ...MOVES,
      "field",
    ]);
  });

  it("offer to reset widths once there are some, at every column", () => {
    const options = { ...DEFAULT_VIEW, widths: { status: 100 } };
    expect(idsOf("titel", options)).toEqual(["widths"]);
    expect(idsOf("termin", options)).toEqual([...MOVES, "widths"]);
    expect(afterColumnItem(tasks, options, "termin", "widths").widths).toBe(
      undefined,
    );
  });

  it("move no further than the ends", () => {
    const options = { ...DEFAULT_VIEW, fields: ["typ", "status"] };
    const blocked = (column: string) =>
      columnItems(tasks, options, column, false).flatMap(({ id, disabled }) =>
        disabled ? [id] : [],
      );
    expect(blocked("typ")).toEqual(["left"]);
    expect(blocked("status")).toEqual(["right"]);
  });
});

describe("a chosen item", () => {
  const after = (item: string, options = {}, column = "deadline") =>
    afterColumnItem(tasks, { ...DEFAULT_VIEW, ...options }, column, item);

  it("sorts and groups, and takes that back when chosen again", () => {
    const up = after("up");
    expect(up).toMatchObject({ sort: "deadline", descending: false });
    const down = after("down", up);
    expect(down).toMatchObject({ sort: "deadline", descending: true });
    expect(after("down", down)).toEqual(DEFAULT_VIEW);
    const grouped = after("group", {}, "status");
    expect(grouped.group).toBe("status");
    expect(after("group", grouped, "status").group).toBe("keine");
  });

  it("moves and hides the column", () => {
    const fields = ["typ", "deadline", "status"];
    expect(after("left", { fields }).fields).toEqual([
      "deadline",
      "typ",
      "status",
    ]);
    expect(after("right", { fields }).fields).toEqual([
      "typ",
      "status",
      "deadline",
    ]);
    expect(after("hide", { fields }).fields).toEqual(["typ", "status"]);
  });
});
