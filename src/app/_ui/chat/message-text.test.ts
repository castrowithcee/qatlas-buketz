import { describe, expect, it } from "vitest";
import { toMarkdown, toShown } from "./message-text";

const ANNA = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const link = (name: string, id: string) => `[@${name}](buketz:account/${id})`;

describe("a mention in the text of a message", () => {
  it.each([
    "Ohne",
    `Hallo ${link("Anna", ANNA)}, siehst du das?`,
    `${link("Anna \\_x\\_ (neu)", ANNA)} und ${link("Anna", OTHER)}`,
    // Two people of one name must not become one.
    `${link("Anna", ANNA)} und ${link("Anna", OTHER)}`,
  ])("comes back as it was stored: %s", (stored) => {
    expect(toMarkdown(toShown(stored))).toBe(stored);
  });

  it("reads as the name, and is one only where the name stands by itself", () => {
    const { text, people } = toShown(`Hallo ${link("Anna", ANNA)}!`);
    expect(text).toBe("Hallo @Anna!");
    expect(toMarkdown({ text: "@Annabell x@Anna @Anna", people })).toBe(
      `@Annabell x@Anna ${link("Anna", ANNA)}`,
    );
  });
});
