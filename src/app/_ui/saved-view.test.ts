import { describe, expect, it } from "vitest";
import { ignoredNotes, moveTarget } from "./saved-view";

const id = "0b9f2a52-7c1e-4a3b-9d3e-1f2a3b4c5d6e";

describe("ignoredNotes", () => {
  it("names the parts once and shows no id", () => {
    const notes = ignoredNotes(
      [
        { key: "gruppe", value: `feld.${id}` },
        { key: "status", value: id },
        { key: "status", value: "x" },
        { key: `feld.${id}`, value: id },
        { key: "felder", value: `feld.${id}` },
      ],
      [{ id: "status", name: "Status", options: [] }],
    );
    expect(notes).toEqual([
      "die Gruppierung",
      "ein Wert im Filter „Status“",
      "ein Filter nach einem Feld, das es hier nicht mehr gibt",
      "Spalten der Tabelle",
    ]);
    expect(notes.join()).not.toContain(id);
  });
});

describe("moveTarget", () => {
  const ids = ["a", "b", "c"];
  it("names the view to stand behind", () => {
    expect(moveTarget(ids, "c", -1)).toBe("a");
    expect(moveTarget(ids, "b", -1)).toBeNull();
    expect(moveTarget(ids, "a", 1)).toBe("b");
  });
  it("does not move past the ends", () => {
    expect(moveTarget(ids, "a", -1)).toBeUndefined();
    expect(moveTarget(ids, "c", 1)).toBeUndefined();
  });
});
