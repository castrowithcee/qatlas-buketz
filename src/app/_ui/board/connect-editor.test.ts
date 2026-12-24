import { describe, expect, it } from "vitest";
import { BoardDocument } from "@/lib/boards/format/document";
import { MAX_ELEMENT_BYTES, MAX_ELEMENTS } from "@/lib/boards/format/limits";
import { add, shape } from "@/lib/boards/format/test-board";
import { checkEdits } from "./connect-editor";

describe("what was drawn", () => {
  const board = BoardDocument.create([shape("a", "a0")]);

  it("is taken as only what changes", () => {
    const { patches, refused, differing } = checkEdits(board, [
      { id: "a", set: { x: 0, y: 4 } },
      { id: "gone", set: { x: 1 } },
      { id: "gone", set: null },
      add(shape("b", "a1", { version: 3 })),
    ]);
    expect(patches).toEqual([
      { id: "a", set: { y: 4 } },
      add(shape("b", "a1")),
    ]);
    expect(refused.size + differing.size).toBe(0);
  });

  it("loses a link that leads nowhere it may", () => {
    for (const link of ["javascript:alert(1)", "data:text/html,x", "//x.org"]) {
      const { patches, refused, differing } = checkEdits(board, [
        { id: "a", set: { link, x: 2 } },
        add(shape("b", "a1", { link })),
      ]);
      expect(patches[0]).toEqual({ id: "a", set: { link: null, x: 2 } });
      expect(patches[1]!.whole!.link).toBeNull();
      expect([...refused]).toEqual(["link"]);
      expect([...differing]).toEqual(["a", "b"]);
    }
    for (const link of [
      "https://example.org/x",
      "mailto:a@example.org",
      "/suche",
    ]) {
      expect(checkEdits(board, [{ id: "a", set: { link } }])).toMatchObject({
        patches: [{ id: "a", set: { link } }],
        refused: new Set(),
      });
    }
  });

  it("is refused when it is too large, and may become smaller", () => {
    const stroke = (count: number) =>
      shape("f", "a1", {
        type: "freedraw",
        points: Array.from({ length: count }, (_, n) => [n + 0.123456, n]),
      });
    const { patches, refused, differing } = checkEdits(board, [
      add(stroke(MAX_ELEMENT_BYTES / 10)),
    ]);
    expect(patches).toEqual([]);
    expect([...refused]).toEqual(["element_too_large"]);
    expect([...differing]).toEqual(["f"]);
    expect(checkEdits(board, [add(stroke(100))]).patches).toHaveLength(1);
  });

  it("ends at the most elements a board has", () => {
    const full = BoardDocument.create(
      Array.from({ length: MAX_ELEMENTS }, (_, n) => shape(`e${n}`, "a0")),
    );
    const more = [add(shape("n1", "a1")), add(shape("n2", "a2"))];
    const change = { id: "e1", set: { x: 1 } };
    const refusal = checkEdits(full, [...more, change]);
    expect(refusal.patches).toEqual([change]);
    expect([...refusal.refused]).toEqual(["too_many_elements"]);
    expect([...refusal.differing]).toEqual(["n1", "n2"]);
    const place = { id: "e0", set: null };
    expect(checkEdits(full, [place, ...more]).patches).toEqual([
      place,
      more[0],
    ]);
  });
});
