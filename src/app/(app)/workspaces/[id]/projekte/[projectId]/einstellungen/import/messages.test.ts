import { describe, expect, it } from "vitest";
import { germanReason, placeOf } from "./messages";

describe("the reasons of the import", () => {
  it("are said in German", () => {
    expect(germanReason("Expected 3 values, found 2.")).toBe(
      "3 Werte erwartet, 2 gefunden.",
    );
    expect(
      germanReason(
        "No row of the file can be imported. The first problem is in line 2, column 1: Not a valid date.",
      ),
    ).toBe(
      "Keine Zeile lässt sich übernehmen. Das erste Problem steht in Zeile 2, Spalte 1: Kein gültiges Datum.",
    );
    expect(germanReason("Invalid input: expected string")).toBe(
      "Der Wert wird nicht angenommen.",
    );
    expect(placeOf(["tasks", 3, "title"])).toBe("Aufgabe 4, Titel");
    expect(placeOf(["source"])).toBe("Quelle");
  });
});
