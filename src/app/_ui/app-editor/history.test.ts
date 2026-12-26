import { describe, expect, it } from "vitest";
import type { AppBlock, AppDocument } from "@/lib/apps/format";
import { addBlock, placeBlock, removeBlock } from "./document";
import {
  editHistory,
  startHistory,
  type History,
  type HistoryAction,
} from "./history";

const PAGE = "pppppppppppp";
const text = (id: string, y: number, h = 1): AppBlock => ({
  ...{ id, x: 0, y, w: 12, h },
  type: "text",
  text: id,
});
const documentOf = (...blocks: AppBlock[]): AppDocument => ({
  version: 1,
  pages: [{ id: PAGE, name: "Heute", kind: "free", blocks }],
});
const run = (state: History, ...actions: HistoryAction[]) =>
  actions.reduce(editHistory, state);
const placesOf = ({ document }: History) =>
  Object.fromEntries(
    document.pages[0]!.blocks.map(({ id, x, y, w, h }) => [id, [x, y, w, h]]),
  );
const place = (
  id: string,
  [x, y, w, h]: [number, number, number, number],
  gesture?: string,
): HistoryAction => ({
  type: "edit",
  change: (document) => placeBlock(document, PAGE, id, { x, y, w, h }),
  ...(gesture && { gesture }),
});
const undo = { type: "undo" } as const;
const redo = { type: "redo" } as const;
const start = () => startHistory(documentOf(text("a", 0), text("b", 1, 3)));

describe("the document", () => {
  it("gets a block at the first free place, and loses it again", () => {
    const before = documentOf(text("a", 0), text("b", 3));
    const more = addBlock(before, PAGE, text("c", 9, 2));
    expect(more.pages[0]!.blocks.at(-1)).toMatchObject({ x: 0, y: 1 });
    expect(removeBlock(more, PAGE, "c")).toEqual(before);
    const wanted = addBlock(before, PAGE, text("c", 0), { x: 0, y: 0 });
    expect(wanted.pages[0]!.blocks.map(({ y }) => y)).toEqual([1, 3, 0]);
  });

  it("stays the same object when there is nothing to change", () => {
    const { document } = start();
    expect(removeBlock(document, PAGE, "x")).toBe(document);
    expect(removeBlock(document, "other", "a")).toBe(document);
    const [a] = document.pages[0]!.blocks;
    expect(placeBlock(document, PAGE, "a", a!)).toBe(document);
    expect(placeBlock(document, PAGE, "x", a!)).toBe(document);
    const full = documentOf(
      ...Array.from({ length: 200 }, (_, n) => text(`t${n}`, n)),
    );
    expect(addBlock(full, PAGE, text("one", 0))).toBe(full);
  });
});

describe("the way back", () => {
  it("leads through every step, and forward again until something else is done", () => {
    const first = start();
    const moved = run(first, place("a", [0, 5, 12, 1]));
    const removed = run(moved, {
      type: "edit",
      change: (document) => removeBlock(document, PAGE, "b"),
    });
    expect(run(removed, undo).document).toBe(moved.document);
    expect(run(removed, undo, undo).document).toBe(first.document);
    expect(run(removed, undo, undo, undo).document).toBe(first.document);
    expect(run(removed, undo, undo, redo, redo, redo).document).toBe(
      removed.document,
    );
    const other = run(removed, undo, place("a", [0, 7, 12, 1]));
    expect(other.future).toEqual([]);
    expect(run(other, undo).document).toBe(moved.document);
  });

  it("holds more than fifty steps", () => {
    let state = start();
    for (let y = 4; y < 64; y++) state = run(state, place("a", [0, y, 12, 1]));
    for (let n = 0; n < 60; n++) state = run(state, undo);
    expect(state.document).toEqual(start().document);
    for (let n = 0; n < 60; n++) state = run(state, redo);
    expect(placesOf(state).a).toEqual([0, 63, 12, 1]);
    for (let y = 64; y < 300; y++) {
      state = run(state, place("a", [0, y, 12, 1]));
    }
    expect(state.past).toHaveLength(100);
  });

  it("takes a movement as one step, and others come back behind it", () => {
    const first = start();
    const over = run(first, place("a", [0, 1, 12, 1], "one"));
    expect(placesOf(over).b).toEqual([0, 2, 12, 3]);
    const past = run(
      over,
      ...[2, 3, 4].map((y) => place("a", [0, y, 12, 1], "one")),
    );
    expect(placesOf(past)).toEqual({ a: [0, 4, 12, 1], b: [0, 1, 12, 3] });
    expect(past.past).toHaveLength(1);
    expect(run(past, undo).document).toBe(first.document);
    const next = run(past, place("a", [0, 5, 12, 1], "two"));
    expect(next.past).toHaveLength(2);
  });

  it("holds nothing of a movement that ends where it began", () => {
    const first = start();
    const state = run(
      first,
      place("a", [0, 9, 12, 1], "one"),
      place("a", [0, 0, 12, 1], "one"),
    );
    expect(state).toEqual(first);
    const again = run(state, place("a", [0, 9, 12, 1], "one"));
    expect(run(again, undo).document).toBe(first.document);
  });

  it("does nothing for an edit without effect", () => {
    const state = run(start(), place("a", [0, 9, 12, 1]), undo);
    expect(run(state, place("a", [0, 0, 12, 1]))).toBe(state);
  });
});

describe("the document of somebody else", () => {
  const theirs = documentOf(text("c", 0));

  it("takes the place of the own one, which is a step back", () => {
    const mine = run(start(), place("a", [0, 9, 12, 1]));
    const state = run(mine, { type: "take", document: theirs });
    expect(state.document).toBe(theirs);
    expect(state.past.at(-1)).toEqual({
      document: mine.document,
      isForeign: true,
    });
    expect(run(state, undo).document).toBe(mine.document);
    expect(run(state, undo, redo).document).toBe(theirs);
    expect(run(state, undo, redo).past.at(-1)!.isForeign).toBe(true);
  });

  it("is a step back when the own one is kept", () => {
    const mine = run(start(), place("a", [0, 9, 12, 1]));
    const state = run(mine, { type: "keep", over: theirs });
    expect(state.document).toBe(mine.document);
    expect(run(state, undo).document).toBe(theirs);
    expect(run(state, undo, undo).document).toEqual(start().document);
  });
});
