import { describe, expect, it } from "vitest";
import { currentEntry, navEntries } from "./nav-entries";

const titles = (workspaceId: string | null, hasPersonal?: boolean) =>
  navEntries(workspaceId, hasPersonal).map((entry) => entry.title);

describe("the entry of the personal area", () => {
  it("is only there for who has one or may have one", () => {
    expect(titles("w")).not.toContain("Persönlicher Bereich");
    expect(titles(null, true)).not.toContain("Persönlicher Bereich");
    expect(titles("w", true).slice(-2)).toEqual([
      "Persönlicher Bereich",
      "Papierkorb",
    ]);
  });

  it("stays current inside an area", () => {
    const entry = navEntries("w", true).at(-2)!;
    expect(currentEntry(entry, "w", "/workspaces/w/persoenlich")).toBe("page");
    expect(
      currentEntry(entry, "w", "/workspaces/w/persoenlich/p/seiten/s"),
    ).toBe("true");
  });
});
