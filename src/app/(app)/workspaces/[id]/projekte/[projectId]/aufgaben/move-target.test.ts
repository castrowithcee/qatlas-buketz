import { describe, expect, it } from "vitest";
import { movable, moveChoices, sectionPlaces } from "./move-target";
import { DEFAULT_VIEW } from "./view-options";

const group = (key: string, ids: string[], more = false) => ({
  key,
  tasks: ids.map((id) => ({ id })),
  more,
});
const sections = [
  { id: "s1", name: "Eins" },
  { id: "s2", name: "Zwei" },
];
const of = (taskId: string, more = false) =>
  Object.fromEntries(
    moveChoices(
      [group("s1", ["a", "b", "c"]), group("s2", ["d"], more)],
      sections,
      "s1",
      taskId,
    ).map((choice) => [choice.id, choice]),
  );

describe("the targets of the move menu", () => {
  it("goes up and down relative to the shown neighbours", () => {
    expect(of("c").up).toMatchObject({ section: "s1", after: "a" });
    expect(of("b").up).toMatchObject({ after: "start" });
    expect(of("a").down).toMatchObject({ after: "b" });
    expect(of("c").front).toMatchObject({ after: "start" });
  });

  it("disables what would not move", () => {
    expect(of("a").up!.disabled).toBe(true);
    expect(of("a").front!.disabled).toBe(true);
    expect(of("c").down!.disabled).toBe(true);
    expect(of("b").down!.disabled).toBe(false);
  });

  it("offers every other section and none, at the end while that is shown", () => {
    expect(Object.keys(of("a")).slice(3)).toEqual([
      "section:s2",
      "section:ohne",
    ]);
    expect(of("a")["section:s2"]).toMatchObject({ after: "end" });
    expect(of("a", true)["section:s2"]).toMatchObject({ after: "start" });
  });
});

describe("the targets without an order", () => {
  it("are only the other sections, at their end", () => {
    const groups = [group("s1", ["a", "b"]), group("s2", ["d"], true)];
    expect(moveChoices(groups, sections, "s1", "a", false)).toMatchObject([
      { section: "s2", after: "end" },
      { section: "ohne", after: "end" },
    ]);
  });
});

describe("reordering", () => {
  it("needs the sections in the ascending order of the project", () => {
    expect(movable(DEFAULT_VIEW)).toBe(true);
    for (const other of [
      { group: "status" },
      { sort: "deadline" },
      { descending: true },
    ]) {
      expect(movable({ ...DEFAULT_VIEW, ...other })).toBe(false);
    }
  });
});

describe("moving a section by one step", () => {
  it("names what it then stands behind", () => {
    const places = sectionPlaces(
      ["a", "b", "c"].map((id) => ({ id, name: id, version: 1 })),
    );
    expect(places.map(({ up, down }) => [up, down])).toEqual([
      [null, "b"],
      ["start", "c"],
      ["a", null],
    ]);
  });
});
