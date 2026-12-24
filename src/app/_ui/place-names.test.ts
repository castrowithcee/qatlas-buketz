import { describe, expect, it } from "vitest";
import { placeLabel } from "./place-names";

describe("the name of a place where one is chosen", () => {
  it("says who sees the own personal area and nothing else", () => {
    expect(placeLabel("personal", "Persönlicher Bereich")).toBe(
      "Persönlicher Bereich (Nur für dich)",
    );
    expect(placeLabel("personal", "Persönlicher Bereich von Anna")).toBe(
      "Persönlicher Bereich von Anna",
    );
    expect(placeLabel("project", "Persönlicher Bereich")).toBe(
      "Persönlicher Bereich",
    );
  });
});
