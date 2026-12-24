import { describe, expect, it } from "vitest";
import {
  actionText,
  triggerText,
  type RuleContext,
  type RuleField,
} from "./sentence";

const field = (
  id: string,
  name: string,
  rest: Partial<RuleField> = {},
): RuleField => ({
  id,
  name,
  type: "number",
  options: [],
  canEmpty: true,
  watched: true,
  choice: false,
  dated: false,
  settable: true,
  isPerson: false,
  label: null,
  ...rest,
});

const context: RuleContext = {
  tables: [
    {
      id: "t",
      name: "Weine",
      fields: [
        field("n", "Bestand"),
        field("d", "Liefertag", { type: "date" }),
        field("p", "Einkauf", { type: "person", isPerson: true }),
        field("b", "Nachbestellen", { type: null, label: "Jetzt bestellen" }),
      ],
    },
  ],
  projects: [{ id: "j", name: "Lager" }],
  people: [{ id: "a", name: "Anna" }],
  webhooks: [{ id: "w", name: "https://example.org/hook" }],
};

describe("triggerText", () => {
  it.each([
    [{ comparison: "lt" as const, value: 12 }, "Bestand sinkt unter 12"],
    [
      { comparison: "gte" as const, value: 2.5 },
      "Bestand steigt auf mindestens 2,5",
    ],
    [{ value: 0 }, "Bestand wird „0“"],
    [{ value: null }, "Bestand geleert"],
    [{}, "Bestand geändert"],
  ])("says what a change has to be: %o", (rest, text) => {
    expect(
      triggerText(
        { type: "entry.field_changed", tableId: "t", fieldId: "n", ...rest },
        context,
      ),
    ).toBe(text);
  });

  it("names days, buttons and what is gone", () => {
    const of = (fieldId: string) => ({ tableId: "t", fieldId });
    expect(
      triggerText(
        {
          type: "entry.field_changed",
          ...of("d"),
          comparison: "lt",
          value: "2026-12-31",
        },
        context,
      ),
    ).toBe("Liefertag wird vor 31.12.2026 gesetzt");
    expect(
      triggerText({ type: "entry.button_pressed", ...of("b") }, context),
    ).toBe("Knopf „Jetzt bestellen“ gedrückt");
    expect(
      triggerText({ type: "entry.date_reached", ...of("x") }, context),
    ).toBe("Gelöschtes Feld erreicht");
  });
});

describe("actionText", () => {
  it("names the project, the person field and what is hidden", () => {
    const text = (action: Parameters<typeof actionText>[0]) =>
      actionText(action, "t", context);
    const task = { type: "create_task" as const, title: "{Name}" };
    expect(text({ ...task, projectId: "j" })).toBe(
      "Aufgabe „{Name}“ in Lager anlegen",
    );
    expect(text({ ...task, projectId: null })).toContain("nicht siehst");
    expect(text({ type: "notify", fieldId: "p" })).toBe(
      "Person aus „Einkauf“ benachrichtigen",
    );
    expect(text({ type: "set_field", fieldId: "n", value: null })).toBe(
      "Bestand leeren",
    );
    expect(text({ type: "call_webhook", webhookId: "w" })).toBe(
      "Webhook „https://example.org/hook“ auslösen",
    );
    expect(text({ type: "call_webhook", webhookId: null })).toContain(
      "nicht siehst",
    );
  });
});
