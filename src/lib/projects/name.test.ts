import { describe, expect, it } from "vitest";
import { normalizeProjectName, PROJECT_NAME_MAX_LENGTH } from "./name";

describe("normalizeProjectName", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeProjectName("  Neues   Projekt ")).toBe("Neues Projekt");
  });

  it("rejects an empty name", () => {
    expect(normalizeProjectName(" \n ")).toBeNull();
  });

  it("rejects a name that is too long", () => {
    expect(
      normalizeProjectName("x".repeat(PROJECT_NAME_MAX_LENGTH)),
    ).not.toBeNull();
    expect(
      normalizeProjectName("x".repeat(PROJECT_NAME_MAX_LENGTH + 1)),
    ).toBeNull();
  });
});
