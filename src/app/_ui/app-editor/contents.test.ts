import { describe, expect, it } from "vitest";
import { contentsOf } from "./contents";
import { documentOf, draftOf, free, frame, options } from "./test-draft";

describe("what the editor draws while a look is not saved yet", () => {
  const stored = {
    ...frame("knopf", 0, 0, 4, 1),
    ...{ type: "button" as const, label: "Los", ruleId: "r" },
  };
  const draft = draftOf(documentOf(free(stored)));
  // The server draws it with the colors that are stored.
  Object.assign(draft.pages[0]!.blocks[0]!, { fill: "red", color: "#112233" });
  const drawn = (block: typeof stored & { fill?: string; color?: string }) =>
    contentsOf(free(block), draft, options).get(block.id)!;

  it("has the chosen colors instead of a placeholder", () => {
    const content = drawn({ ...stored, fill: "sky", color: "blue" });
    expect(content.isStored).toBe(true);
    expect(content.drawn).toMatchObject({ fill: "sky", color: "blue" });
  });

  it("drops a color that is taken away", () => {
    const content = drawn(stored);
    expect(content.drawn).not.toHaveProperty("fill");
    expect(content.drawn).not.toHaveProperty("color");
  });
});
