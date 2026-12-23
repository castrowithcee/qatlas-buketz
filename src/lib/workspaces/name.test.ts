import { describe, expect, it } from "vitest";
import { normalizeWorkspaceName, WORKSPACE_NAME_MAX_LENGTH } from "./name";

describe("normalizeWorkspaceName", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeWorkspaceName("  Acme \n  GmbH ")).toBe("Acme GmbH");
  });

  it("rejects an empty name", () => {
    expect(normalizeWorkspaceName("   ")).toBeNull();
  });

  it("rejects control characters", () => {
    expect(normalizeWorkspaceName("Acme\u0000")).toBeNull();
  });

  it("rejects a name that is too long", () => {
    expect(
      normalizeWorkspaceName("x".repeat(WORKSPACE_NAME_MAX_LENGTH)),
    ).not.toBeNull();
    expect(
      normalizeWorkspaceName("x".repeat(WORKSPACE_NAME_MAX_LENGTH + 1)),
    ).toBeNull();
  });
});
