import { describe, expect, it } from "vitest";
import { isPhoneBar } from "./phone-bar-rules";

describe("the choice for the bar of a phone", () => {
  const known = ["a", "b", "c", "d", "e", "f"];

  it("holds one to five known areas in any order", () => {
    expect(isPhoneBar(["a"], known)).toBe(true);
    expect(isPhoneBar(["e", "d", "c", "b", "a"], known)).toBe(true);
  });

  it("is nothing else", () => {
    for (const value of [
      ...[[], known, ["a", "a"], ["a", "x"], ["a", 1]],
      ...["a", null, undefined, { 0: "a", length: 1 }],
    ]) {
      expect(isPhoneBar(value, known), JSON.stringify(value)).toBe(false);
    }
  });
});
