import { describe, expect, it } from "vitest";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import { copyCell, readCell } from "./cell-text";
import { sameTexts, textsOf } from "./entry-text";
import { entryOf, fieldOf } from "./test-table";
import type { EntryField } from "./types";

const people: BasePerson[] = [
  { id: "anna", name: "Anna Weber", member: true },
  { id: "one", name: "Max Kurz", member: true },
  { id: "two", name: "Max Kurz", member: true },
  { id: "gone", name: "Früher", member: false },
];
const read = (field: EntryField, text: string, current?: string[]) => {
  const cell = readCell(field, text, people, current);
  return cell.reason === undefined ? cell.texts : cell.reason;
};
const NO_NUMBER = "Das ist keine Zahl.";
const plain = fieldOf("number", { format: { kind: "plain" } });
const percent = fieldOf("number", { format: { kind: "percent" } });
const euro = fieldOf("number", {
  format: { kind: "currency", currency: "EUR" },
});
const francs = fieldOf("number", {
  format: { kind: "currency", currency: "CHF" },
});

describe("a number", () => {
  it.each([
    ["1234,5", "1234.5"],
    ["1.234,5", "1234.5"],
    ["1234.5", "1234.5"],
    ["1.234", "1234"],
    ["1.234.567", "1234567"],
    ["0.123", "0.123"],
    [" -7 ", "-7"],
    ["\u22127", "-7"],
    ["12,50 €", "12.5"],
  ])("is read from %j", (text, number) => {
    expect(read(plain, text)).toEqual([number]);
  });

  it.each([
    "viel",
    "1,234.5",
    "1.23.456",
    "12 34",
    "5 %",
    "1,",
    "--1",
    "1e999",
  ])("is not guessed from %j", (text) => {
    expect(read(plain, text)).toBe(NO_NUMBER);
  });

  it("takes the unit of its format and no other", () => {
    expect(read(euro, "1.234,50\u00a0€")).toEqual(["1234.5"]);
    expect(read(euro, "€ 12")).toEqual(["12"]);
    expect(read(euro, "12 EUR")).toEqual(["12"]);
    expect(read(euro, "12")).toEqual(["12"]);
    expect(read(euro, "12 $")).toBe(NO_NUMBER);
    expect(read(francs, "12,00 CHF")).toEqual(["12"]);
    expect(read(percent, "12,5 %")).toEqual(["12.5"]);
    expect(read(percent, "12 €")).toBe(NO_NUMBER);
  });
});

it("reads dates and yes or no, nothing that could be another one", () => {
  const date = fieldOf("date");
  expect(read(date, "03.02.2026")).toEqual(["2026-02-03"]);
  expect(read(date, "3.2.2026")).toEqual(["2026-02-03"]);
  expect(read(date, "2026-02-03")).toEqual(["2026-02-03"]);
  for (const text of ["31.02.2026", "3.2.26", "02/03/2026", "morgen"]) {
    expect(read(date, text), text).toContain("Das ist kein Datum");
  }
  const check = fieldOf("checkbox");
  for (const text of ["Ja", "wahr", "x", "WAHR"]) {
    expect(read(check, text)).toEqual(["true"]);
  }
  for (const text of ["nein", "Falsch"]) {
    expect(read(check, text)).toEqual(["false"]);
  }
  expect(read(check, "vielleicht")).toContain("Möglich sind");
  expect(read(check, "")).toEqual([]);
});

const option = (id: string, name: string, active = true) => ({
  id,
  name,
  active,
  color: "red" as const,
});

describe("names", () => {
  it("lead to the one option or person that has them", () => {
    const one = fieldOf("single_select", {
      options: [
        option("a", "Rot"),
        option("b", "rot"),
        option("c", "Alt", false),
      ],
    });
    expect(read(one, "Rot")).toEqual(["a"]);
    expect(read(one, "rot")).toEqual(["b"]);
    expect(read(one, "ROT")).toContain("mehrere Namen");
    expect(read(one, "Blau")).toContain("gibt es nicht");
    // One that is not offered any more can only stay.
    expect(read(one, "Alt")).toContain("gibt es nicht");
    expect(read(one, "Alt", ["c"])).toEqual(["c"]);
    const person = fieldOf("person");
    expect(read(person, "anna weber")).toEqual(["anna"]);
    expect(read(person, "Max Kurz")).toContain("mehrere Namen");
    expect(read(person, "Früher")).toContain("gibt es hier nicht");
  });

  it("can hold a comma themselves", () => {
    const several = fieldOf("multi_select", {
      options: [
        option("r", "Rot"),
        option("w", "Weiß"),
        option("m", "Mild, süß"),
      ],
    });
    expect(read(several, "Rot, Mild, süß,Weiß")).toEqual(["r", "m", "w"]);
    expect(read(several, "Rot, Rot")).toEqual(["r"]);
    expect(read(several, "Rot, Blau")).toContain("gibt es nicht");
    expect(read(several, "Rot,")).toContain("gibt es nicht");
    const both = fieldOf("multi_select", {
      options: [option("a", "A"), option("b", "B"), option("ab", "A, B")],
    });
    expect(read(both, "A, B")).toContain("mehrere Namen");
  });
});

describe("what is copied", () => {
  const options = [option("r", "Rot"), option("m", "Mild, süß")];
  const cases: [EntryField, BaseEntry["values"][string], string][] = [
    [plain, 1234567.25, "1.234.567,25"],
    [plain, 0, "0"],
    [plain, 1e-15, "1e-15"],
    [euro, -1234.5, "-1.234,50\u00a0€"],
    // Shown it is rounded.
    [euro, 0.125, "0,125"],
    [percent, 12.5, "12,5\u00a0%"],
    [fieldOf("date"), "2026-02-03", "03.02.2026"],
    [fieldOf("checkbox"), false, "Nein"],
    [fieldOf("single_select", { options }), "m", "Mild, süß"],
    [fieldOf("multi_select", { options }), ["m", "r"], "Mild, süß, Rot"],
    [fieldOf("person"), "anna", "Anna Weber"],
    [fieldOf("text"), " =1+1 ", " =1+1 "],
    [fieldOf("long_text"), "a\n\tb", "a\n\tb"],
    [fieldOf("url"), "https://a.example/?q=1", "https://a.example/?q=1"],
    [fieldOf("email"), "a@example.com", "a@example.com"],
  ];
  it.each(cases)(
    "of %o reads as shown and gives %j again",
    (field, value, text) => {
      const entry = entryOf("e", { [field.id]: value });
      expect(copyCell(entry, field, people)).toBe(text);
      const back = read(field, text);
      expect(Array.isArray(back) && sameTexts(back, textsOf(value))).toBe(true);
    },
  );

  it("is empty without a value, and names what is linked", () => {
    expect(copyCell(entryOf("e"), plain, people)).toBe("");
    const formula = fieldOf("formula", {
      reads: { type: "number", format: { kind: "percent" }, options: [] },
    });
    const precise = entryOf("e", { formula: 0.123456789012 });
    expect(copyCell(precise, formula, people)).toBe("0,123456789012");
    expect(copyCell(entryOf("e"), formula, people)).toBe("");
    const link = fieldOf("link");
    const targets = [
      { id: "1", name: "Halle" },
      { id: "2", name: null },
    ];
    const entry = entryOf(
      "e",
      { link: ["1", "2"] },
      { links: { link: { targets, hidden: 0 } } },
    );
    expect(copyCell(entry, link, people)).toBe("Halle, Ohne Namen");
  });
});
