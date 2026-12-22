import { describe, expect, it } from "vitest";
import {
  normalizeTeamspaceDescription,
  normalizeTeamspaceName,
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "./rules";

describe("normalizeTeamspaceName", () => {
  it("trims, collapses whitespace and keeps to one line", () => {
    expect(normalizeTeamspaceName("  Server \n Doku ")).toBe("Server Doku");
    expect(
      normalizeTeamspaceName("x".repeat(TEAMSPACE_NAME_MAX_LENGTH)),
    ).not.toBeNull();
  });

  it("rejects what is empty, too long or not storable", () => {
    for (const name of [
      " \n ",
      "x".repeat(TEAMSPACE_NAME_MAX_LENGTH + 1),
      "a\0b",
      "a\ud800",
    ]) {
      expect(normalizeTeamspaceName(name)).toBeNull();
    }
  });
});

describe("normalizeTeamspaceDescription", () => {
  it("may be empty and have several lines", () => {
    expect(normalizeTeamspaceDescription("  ")).toBe("");
    expect(normalizeTeamspaceDescription(" a\n\nb ")).toBe("a\n\nb");
  });

  it("rejects what is too long or not storable", () => {
    for (const text of [
      "x".repeat(TEAMSPACE_DESCRIPTION_MAX_LENGTH + 1),
      "a\0b",
      "a\ud800",
    ]) {
      expect(normalizeTeamspaceDescription(text)).toBeNull();
    }
  });
});
