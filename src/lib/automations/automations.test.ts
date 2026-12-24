import { describe, expect, it } from "vitest";
import { TITLE_MAX_LENGTH } from "@/lib/tasks/rules";
import {
  BASE_FAILURE_REASONS,
  BASE_PAUSE_REASONS,
  BASE_PLACEHOLDERS,
} from "./base-rules";
import {
  checkTitleTemplate,
  customFieldId,
  fillTitle,
  isSettableField,
  isTriggerField,
  readFieldValue,
} from "./rules";

const id = "0b6f5c1e-1111-4222-8333-444455556666";
const values = { Name: "Angebot", Projekt: "Umzug", Datum: "24.12.2026" };

describe("the title of a new task", () => {
  it("takes known placeholders only", () => {
    expect(
      checkTitleTemplate("  {Name}  prüfen ({Projekt}, {Datum}) "),
    ).toEqual({ title: "{Name} prüfen ({Projekt}, {Datum})" });
    for (const title of ["{name}", "{Name} {Foo}", "{}", "{ Name }"]) {
      expect(checkTitleTemplate(title), title).toHaveProperty("message");
    }
    expect(checkTitleTemplate("Klammer { allein }x{")).toHaveProperty(
      "message",
    );
    expect(checkTitleTemplate("Klammer { allein")).toHaveProperty("title");
    expect(checkTitleTemplate("  ")).toHaveProperty("message");
    expect(checkTitleTemplate("x".repeat(TITLE_MAX_LENGTH + 1))).toHaveProperty(
      "message",
    );
  });

  it("never reads what is put in for placeholders", () => {
    expect(fillTitle("{Name} in {Projekt}", values)).toBe("Angebot in Umzug");
    expect(
      fillTitle("{Name} am {Datum}", { ...values, Name: "{Datum} $& $1" }),
    ).toBe("{Datum} $& $1 am 24.12.2026");
  });

  it("stays one line within the longest title", () => {
    const long = fillTitle("Prüfen: {Name}", {
      ...values,
      Name: "x".repeat(TITLE_MAX_LENGTH),
    });
    expect(long).toHaveLength(TITLE_MAX_LENGTH);
    expect(long.startsWith("Prüfen: x")).toBe(true);
    // No half of a character that takes two.
    const cut = fillTitle("a{Name}", { ...values, Name: "🎄".repeat(300) });
    expect(cut).toHaveLength(TITLE_MAX_LENGTH - 1);
    expect(cut.isWellFormed()).toBe(true);
    expect(fillTitle("{Projekt} x", { ...values, Projekt: "a\n b" })).toBe(
      "a b x",
    );
  });
});

describe("a rule of a base", () => {
  it("has placeholders of its own", () => {
    const title = "{Name} in {Tabelle}, {Base} am {Datum}";
    expect(checkTitleTemplate(title, BASE_PLACEHOLDERS)).toEqual({ title });
    expect(checkTitleTemplate("{Projekt}", BASE_PLACEHOLDERS)).toHaveProperty(
      "message",
    );
    expect(checkTitleTemplate(title)).toHaveProperty("message");
    expect(
      fillTitle(title, {
        Name: "{Base}",
        Tabelle: "Weine",
        Base: "Keller",
        Datum: "24.12.2026",
      }),
    ).toBe("{Base} in Weine, Keller am 24.12.2026");
  });

  it("knows nothing of webhooks and tasks that set it off", () => {
    expect(BASE_PAUSE_REASONS).not.toContain("webhook_unavailable");
    expect(BASE_FAILURE_REASONS).not.toContain("task_unavailable");
    expect(BASE_FAILURE_REASONS).toContain("entry_unavailable");
  });
});

describe("the fields of a rule", () => {
  it("are those of the history, status and dates each on one side only", () => {
    expect(isTriggerField("deadline")).toBe(true);
    expect(isTriggerField("status")).toBe(false);
    expect(isTriggerField("description")).toBe(false);
    expect(isSettableField("status")).toBe(true);
    // Reaching a date that a rule set would set off the next one.
    expect(isSettableField("deadline")).toBe(false);
    expect(isSettableField("constructor")).toBe(false);
    expect(customFieldId(`customFields.${id.toUpperCase()}`)).toBe(id);
    expect(customFieldId("customFields.x")).toBeNull();
    expect(customFieldId(id)).toBeNull();
  });

  it("take values in the form a task carries them", () => {
    expect(readFieldValue("status", id.toUpperCase())).toBe(id);
    expect(readFieldValue("status", null)).toBeUndefined();
    expect(readFieldValue("assignee", null)).toBeNull();
    expect(readFieldValue("type", "x")).toBeUndefined();
    expect(readFieldValue("priority", "high")).toBe("high");
    expect(readFieldValue("priority", "hoch")).toBeUndefined();
    expect(readFieldValue("milestone", "true")).toBeUndefined();
    expect(readFieldValue("milestone", false)).toBe(false);
    expect(readFieldValue("labels", [id, id.toUpperCase()])).toEqual([id]);
    expect(readFieldValue("labels", id)).toBeUndefined();
  });
});
