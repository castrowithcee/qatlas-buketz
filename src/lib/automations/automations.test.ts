import { describe, expect, it } from "vitest";
import { TITLE_MAX_LENGTH } from "@/lib/tasks/rules";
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
