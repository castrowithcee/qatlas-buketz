import { expect, it } from "vitest";
import { normalizeProjectCode } from "./code";

it("takes two to six letters or digits, in capitals", () => {
  expect(normalizeProjectCode(" web ")).toBe("WEB");
  expect(normalizeProjectCode("A1")).toBe("A1");
  expect(normalizeProjectCode("ABC123")).toBe("ABC123");
});

it.each(["", "A", "ABCDEFG", "WE-B", "WE B", "ÜB", "WEB\n1"])(
  "refuses %j",
  (raw) => {
    expect(normalizeProjectCode(raw)).toBeNull();
  },
);
