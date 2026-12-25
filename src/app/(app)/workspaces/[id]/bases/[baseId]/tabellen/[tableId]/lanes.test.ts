import { describe, expect, it } from "vitest";
import {
  cardMoves,
  chosenMove,
  droppedBehind,
  lanesOf,
  type Lane,
} from "./lanes";
import { sectionKey, type Section } from "./lines";
import type { GroupValue } from "./request";
import { fieldOf } from "./test-table";

const people = [
  { id: "me", name: "Anna", member: true },
  { id: "former", name: "Früher", member: false },
];
const kind = fieldOf("single_select", { id: "kind", name: "Art" });
const who = fieldOf("person", { id: "who", name: "Einkauf" });
const sections = (...groups: [GroupValue, number][]): Section[] =>
  groups.map(([value, count]) => ({
    key: sectionKey(value),
    count,
    group: { value },
  }));
const told = (lanes: Lane[]) =>
  lanes.map(({ name, section, texts }) => [name, section.count, texts]);

describe("the columns of a board", () => {
  it("are all options that can be chosen, in their order, and one without", () => {
    expect(told(lanesOf(kind, sections(["b", 3]), people))).toEqual([
      ["A", 0, ["a"]],
      ["B", 3, ["b"]],
      ["Ohne Art", 0, []],
    ]);
    const down = lanesOf(kind, sections(["b", 3], [null, 2]), people, true);
    expect(told(down)).toEqual([
      ["B", 3, ["b"]],
      ["A", 0, ["a"]],
      ["Ohne Art", 2, []],
    ]);
  });

  it("keep a deactivated option while entries have it, and take nothing into it", () => {
    const lanes = lanesOf(kind, sections(["a", 1], ["old", 2]), people);
    expect(told(lanes)).toEqual([
      ["A", 1, ["a"]],
      ["B", 0, ["b"]],
      ["Alt (deaktiviert)", 2, null],
      ["Ohne Art", 0, []],
    ]);
    // An option that somebody has just added counts, too.
    expect(told(lanesOf(kind, sections(["new", 4]), people))[2]).toEqual([
      "Unbekannt",
      4,
      null,
    ]);
  });

  it("are the people that entries name, and take none that has left", () => {
    const groups = sections(["former", 1], ["me", 2], [null, 5]);
    expect(told(lanesOf(who, groups, people))).toEqual([
      ["Früher", 1, null],
      ["Anna", 2, ["me"]],
      ["Ohne Einkauf", 5, []],
    ]);
  });
});

describe("the ways of a card", () => {
  const lanes = lanesOf(kind, sections(["a", 3], ["old", 1]), people);
  const [a, b, old] = lanes as [Lane, Lane, Lane, Lane];
  const off = (offset: number) =>
    cardMoves(lanes, a.key, offset, 3, true).steps.map(
      ({ disabled }) => disabled,
    );

  it("lead up and down as far as the column reaches, unless it is sorted", () => {
    expect([off(0), off(1), off(2)]).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
    expect(cardMoves(lanes, a.key, 1, 3, false).steps).toEqual([]);
  });

  it("lead to every column that takes it, its own one is chosen", () => {
    const names = (own: Lane) =>
      cardMoves(lanes, own.key, 0, 3, true).lanes.map(({ label, checked }) => [
        label,
        checked,
      ]);
    expect(names(a)).toEqual([
      ["A", true],
      ["B", false],
      ["Ohne Art", false],
    ]);
    expect(names(old)[2]).toEqual(["Alt (deaktiviert)", true]);
  });

  it("end behind the entry that then stands before it", () => {
    const go = (id: string, offset: number) =>
      chosenMove(id, lanes, a.key, offset);
    expect(go("up", 1)).toEqual({ to: a, behind: null });
    expect(go("up", 2)).toEqual({ to: a, behind: 0 });
    expect(go("down", 0)).toEqual({ to: a, behind: 1 });
    const { lanes: items } = cardMoves(lanes, a.key, 0, 3, true);
    expect(go(items[1]!.id, 0)).toEqual({ to: b });
    expect(go(items[0]!.id, 0)).toBeNull();
  });
});

it("knows what something dropped comes behind, also when that is not loaded", () => {
  expect(droppedBehind("e", 0)).toBe("e");
  expect(droppedBehind("line 57", 40)).toBe(57);
  expect(droppedBehind(null, 0)).toBeNull();
  // The cards above are not drawn.
  expect(droppedBehind(null, 40)).toBe(39);
});
