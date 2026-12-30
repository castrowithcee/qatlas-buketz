import { describe, expect, it } from "vitest";
import {
  normalizeTemplateDescription,
  normalizeTemplateName,
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_NAME_MAX_LENGTH,
} from "./rules";

describe("the name of a template", () => {
  it("is one line of text", () => {
    expect(normalizeTemplateName("  Protokoll \n  Woche ")).toBe(
      "Protokoll Woche",
    );
    expect(normalizeTemplateName(" \n ")).toBeNull();
    expect(normalizeTemplateName("a\u0000b")).toBeNull();
    expect(normalizeTemplateName("\ud800")).toBeNull();
    const longest = "x".repeat(TEMPLATE_NAME_MAX_LENGTH);
    expect(normalizeTemplateName(longest)).toBe(longest);
    expect(normalizeTemplateName(`${longest}x`)).toBeNull();
  });
});

describe("its description", () => {
  it("may be empty", () => {
    expect(normalizeTemplateDescription("  ")).toBe("");
    expect(
      normalizeTemplateDescription(
        "x".repeat(TEMPLATE_DESCRIPTION_MAX_LENGTH + 1),
      ),
    ).toBeNull();
  });
});
