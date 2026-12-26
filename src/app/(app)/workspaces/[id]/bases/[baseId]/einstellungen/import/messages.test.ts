import { describe, expect, it } from "vitest";
import { valueText } from "./messages";

const names = new Map([["a", "Anna"]]);

describe("valueText", () => {
  it("names what is known and hides ids", () => {
    expect(valueText(["a", { originId: "x" }], names)).toBe("Anna, x");
    expect(valueText("11111111-2222-3333-4444-555555555555", names)).toBe(
      "verknüpfter Eintrag",
    );
    expect(valueText(null, names)).toBe("leer");
    expect(valueText(false, names)).toBe("Nein");
  });
});
