import { describe, expect, it } from "vitest";
import { hiddenShortIdCodes, normalizeProjectCode } from "./code";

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

describe("hiddenShortIdCodes", () => {
  it("names a code only when every project of it hides the ids", () => {
    const project = (code: string, hidesShortIds: boolean) => ({
      code,
      hidesShortIds,
    });
    expect(
      hiddenShortIdCodes([
        project("WEB", true),
        project("KAT", true),
        project("KAT", false),
        project("APP", false),
      ]),
    ).toEqual(["WEB"]);
  });
});
