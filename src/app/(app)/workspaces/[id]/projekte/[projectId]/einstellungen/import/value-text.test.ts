import { describe, expect, it } from "vitest";
import { changeTexts, problemText, unmappedText } from "./value-text";

const id = "11111111-1111-1111-1111-111111111111";
const known = {
  names: new Map([[id, "In Arbeit"]]),
  titles: new Map([[id, "Alte Aufgabe"]]),
};

describe("the values of an import", () => {
  it("are said in German, without ids", () => {
    const text = (field: string, oldValue: unknown, newValue: unknown) =>
      changeTexts({ field, oldValue, newValue }, known);
    expect(text("status", null, id)).toEqual({
      label: "Status",
      before: "leer",
      after: "In Arbeit",
    });
    expect(text("priority", "none", "urgent").after).toBe("Dringend");
    expect(text("deadline", null, { date: "2026-01-02" }).after).toBe(
      "02.01.2026",
    );
    expect(
      text("parent", { originId: "a", taskId: id, hidden: false }, null).before,
    ).toBe("„Alte Aufgabe“");
    expect(
      text("parent", { originId: null, taskId: null, hidden: true }, null)
        .before,
    ).toBe("eine Aufgabe, die du nicht sehen darfst");
    expect(
      text("labels", [id, "22222222-2222-2222-2222-222222222222"], []),
    ).toMatchObject({ before: "In Arbeit, (nicht mehr vorhanden)" });
  });

  it("explains what was left out", () => {
    expect(
      problemText(
        {
          code: "forbidden",
          field: "parent",
          message: "Overwriting needs the permission to manage the project.",
          references: ["7"],
        },
        known,
      ),
    ).toBe(
      "Hauptaufgabe: Überschreiben darf nur ein Projektverwalter. Kennung: 7",
    );
    expect(
      unmappedText(
        {
          field: "status",
          name: null,
          value: "Neu",
          reason: "not_mapped",
          message: null,
        },
        known,
      ),
    ).toBe("Status: Neu. Kein Ziel zugeordnet.");
  });
});
