import { describe, expect, it } from "vitest";
import {
  byId,
  compareElements,
  conflictsOf,
  patchesBetween,
  patchesOfFile,
} from "./diff";
import { BoardDocument } from "./document";
import { readExcalidraw, writeExcalidraw } from "./file";
import { arrow, bindingTo, shape, text } from "./test-board";
import { viewOf } from "./view";

const elements = [
  shape("box", "a0", { future: { keep: [1, 2] } }),
  text("label", "a1", { containerId: "box" }),
  arrow("line", "a2", { startBinding: bindingTo("box") }),
  { ...shape("new-type", "a2"), type: "hologram" },
];
const board = () => BoardDocument.create(elements);
const file = (of = board()) => {
  const read = readExcalidraw(writeExcalidraw(viewOf(of.all())).json);
  if (!read.ok) throw new Error(read.problem);
  return read.elements;
};

describe("patchesBetween", () => {
  it("leads from one state to the other and holds only what differs", () => {
    const from = board();
    const after = [
      shape("box", "a0", { x: 7 }),
      ...elements.slice(2),
      shape("more", "a3"),
    ];
    const patches = patchesBetween(from.all(), after);
    expect(patches).toEqual([
      { id: "box", set: { x: 7, future: undefined } },
      { id: "more", set: after[3], whole: after[3] },
      { id: "label", set: null },
    ]);
    from.edit(patches);
    expect(byId(from.all())).toEqual(byId(after));
    expect(patchesBetween(from.all(), after)).toEqual([]);
  });
});

describe("patchesOfFile", () => {
  it("finds nothing in a file that nobody changed, however it was repaired", () => {
    const damaged = BoardDocument.create([
      ...elements,
      text("second", "a1", { containerId: "box" }),
      arrow("loose", "?", { endBinding: bindingTo("gone") }),
    ]);
    const shown = viewOf(damaged.all());
    expect(patchesOfFile(shown, file(damaged))).toEqual([]);
  });

  it("takes the order of the file where it has no index", () => {
    const [box, label, line, unknown] = file();
    const unordered = { ...label!, index: undefined };
    const patches = patchesOfFile(viewOf(board().all()), [
      box!,
      line!,
      unknown!,
      unordered,
    ]);
    const changed = board();
    changed.edit(patches);
    expect(viewOf(changed.all()).map(({ id }) => id)).toEqual([
      "box",
      "line",
      "new-type",
      "label",
    ]);
  });
});

describe("conflictsOf", () => {
  const base = byId(elements);
  const now = (set: object) =>
    byId([
      shape("box", "a0", { ...elements[0], ...set }),
      ...elements.slice(2),
    ]);

  it("names fields that others changed to something else", () => {
    const patches = [{ id: "box", set: { x: 5, y: 5 } }];
    expect(conflictsOf(patches, base, now({ x: 1, width: 9 }))).toEqual([
      { id: "box", field: "x" },
    ]);
    expect(conflictsOf(patches, base, now({ x: 5, width: 9 }))).toEqual([]);
  });

  it("does not remove what others changed, nor change what they removed", () => {
    const remove = [{ id: "box", set: null }];
    expect(conflictsOf(remove, base, now({ width: 9 }))).toEqual([
      { id: "box", field: "width" },
    ]);
    expect(conflictsOf(remove, base, now({}))).toEqual([]);
    const label = [{ id: "label", set: { text: "x" } }];
    expect(conflictsOf(label, base, now({}))).toEqual([
      { id: "label", field: null },
    ]);
    expect(conflictsOf([{ id: "label", set: null }], base, now({}))).toEqual(
      [],
    );
  });
});

it("compares two versions by their elements", () => {
  const after = [
    shape("box", "a0", { ...elements[0], x: 3, link: "/a" }),
    elements[2]!,
    elements[3]!,
    shape("more", "a4"),
  ];
  expect(compareElements(elements, after)).toEqual({
    added: [{ id: "more", type: "rectangle" }],
    removed: [{ id: "label", type: "text" }],
    changed: [{ id: "box", type: "rectangle", fields: ["x", "link"] }],
  });
});
