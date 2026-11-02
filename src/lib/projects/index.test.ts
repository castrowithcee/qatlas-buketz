import { describe, expect, it } from "vitest";
import { normalizeProjectName } from "@/lib/projects";

describe("normalizeProjectName", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeProjectName("  Neues   Projekt ")).toBe("Neues Projekt");
  });
});
