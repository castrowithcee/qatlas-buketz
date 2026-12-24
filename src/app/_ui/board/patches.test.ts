import { describe, expect, it } from "vitest";
import { BoardDocument } from "@/lib/boards/format/document";
import type { Patch } from "@/lib/boards/format/element";
import { add, shape } from "@/lib/boards/format/test-board";
import { COLLAB_MESSAGE_MAX_BYTES } from "@/lib/pages/collab-protocol";
import { mergePatches, splitPatches, stillMissing } from "./patches";

const set = (id: string, fields: Record<string, unknown>): Patch => ({
  id,
  set: fields,
});
const gone = (id: string): Patch => ({ id, set: null });

describe("patches", () => {
  it("lead to the same board when they are merged", () => {
    const steps = [
      set("a", { x: 1 }),
      add(shape("b", "a1")),
      set("a", { y: 2, link: undefined }),
      set("b", { x: 5 }),
      gone("c"),
      set("c", { x: 9 }),
      add(shape("d", "a4")),
      gone("d"),
      gone("e"),
      add(shape("e", "a5", { x: 7 })),
    ];
    const start = [
      shape("a", "a0", { link: "https://example.org" }),
      shape("c", "a2"),
      shape("e", "a3", { x: 1 }),
    ];
    const [one, other] = [
      BoardDocument.create(start),
      BoardDocument.create(start),
    ];
    one.edit(steps);
    const merged = mergePatches(steps);
    expect(merged).toHaveLength(5);
    other.edit(merged);
    expect(other.all()).toEqual(one.all());
    expect(one.get("a")).toMatchObject({ x: 1, y: 2 });
    expect(one.get("c")).toBeUndefined();
  });

  it("only bring along what the board does not have", () => {
    const board = BoardDocument.create([
      shape("a", "a0", { x: 1 }),
      shape("b", "a1"),
    ]);
    const made = shape("n", "a5");
    expect(
      stillMissing(
        [
          set("a", { x: 1, y: 3 }),
          add(shape("b", "a1")),
          set("deleted", { x: 1 }),
          gone("deleted, too"),
          add(made),
        ],
        board,
      ),
    ).toEqual([set("a", { y: 3 }), add(made)]);
  });

  it("are split so that each part fits into a message", () => {
    const text = "ä".repeat(60_000);
    const patches = Array.from({ length: 30 }, (_, n) =>
      add(shape(`e${n}`, `a${n}`, { type: "text", text })),
    );
    const parts = splitPatches(patches);
    expect(parts.flat()).toEqual(patches);
    expect(parts.length).toBeGreaterThan(5);
    for (const part of parts) {
      const update = BoardDocument.create().edit(part)!;
      expect(update.length).toBeLessThan(COLLAB_MESSAGE_MAX_BYTES * 0.9);
    }
    expect(splitPatches([])).toEqual([]);
  });
});
