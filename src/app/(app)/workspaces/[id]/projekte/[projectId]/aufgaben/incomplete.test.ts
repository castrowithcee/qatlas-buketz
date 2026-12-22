import { describe, expect, it } from "vitest";
import { incompleteMessage } from "./incomplete";

describe("the message for a task that cannot be done", () => {
  it("names the fields, the visible projects and the next step", () => {
    const a = { id: "1", name: "A" };
    const b = { id: "2", name: "B" };
    expect(
      incompleteMessage(
        [
          { name: "Budget", projects: [a, b], hiddenProject: false },
          { name: "Freigabe", projects: [], hiddenProject: true },
          { name: "Kunde", projects: [a], hiddenProject: true },
        ],
        "Fülle sie aus.",
      ),
    ).toBe(
      "Die Aufgabe lässt sich noch nicht erledigen, weil Pflichtfelder leer sind: „Budget“ (Pflicht in „A“ und „B“), „Freigabe“ (Pflicht in einem weiteren Projekt), „Kunde“ (Pflicht in „A“ und einem weiteren Projekt). Fülle sie aus.",
    );
  });
});
