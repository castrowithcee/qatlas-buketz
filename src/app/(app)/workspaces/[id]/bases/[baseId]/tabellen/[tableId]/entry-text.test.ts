import { describe, expect, it } from "vitest";
import type { BaseEntry } from "@/lib/bases";
import {
  entryName,
  entryPreview,
  groupText,
  readTexts,
  valueTexts,
} from "./entry-text";
import type { EntryField, ShownAs } from "./types";

const people = [{ id: "p", name: "Anna", member: true }];
const as = (type: ShownAs["type"], more: Partial<ShownAs> = {}): ShownAs => ({
  type,
  format: null,
  options: [
    { id: "a", name: "Rot", color: "red", active: true },
    { id: "b", name: "Alt", color: "gray", active: false },
  ],
  ...more,
});
const currency = { kind: "currency", currency: "EUR" } as const;

describe("a value as text", () => {
  it.each<[ShownAs, unknown, string[]]>([
    [as("text"), "Zeile", ["Zeile"]],
    [as("number"), 1234.5, ["1.234,5"]],
    [as("number"), 0, ["0"]],
    [as("number", { format: { kind: "percent" } }), 12, ["12\u00a0%"]],
    [as("number", { format: currency }), 1083.6, ["1.083,60\u00a0€"]],
    [as("date"), "2027-01-02", ["02.01.2027"]],
    [as("checkbox"), false, ["Nein"]],
    [as("single_select"), "b", ["Alt"]],
    [as("multi_select"), ["a", "b"], ["Rot", "Alt"]],
    [as("person"), "p", ["Anna"]],
    [as("created_by"), "gone", ["Unbekannte Person"]],
    [as("created_at"), "2027-01-02T23:30:00.000Z", ["03.01.2027, 00:30"]],
    [as("number"), null, []],
    [as("multi_select"), undefined, []],
  ])("%j with %j", (shown, value, texts) => {
    expect(valueTexts(shown, value, people)).toEqual(texts);
  });

  it("names an entry and previews its first values", () => {
    const field = (id: string, shown: ShownAs, reads: ShownAs | null = null) =>
      ({ ...shown, id, name: id, reads }) as EntryField;
    const fields = [
      field("name", as("text")),
      field("ja", as("checkbox")),
      field("preis", as("number", { format: currency })),
      field("winzer", as("link")),
      { id: "bild", type: "file" } as EntryField,
      field("summe", as("lookup"), as("number")),
      field("geheim", as("lookup")),
      field("leer", as("text")),
      field("ort", as("text")),
      field("zuviel", as("text")),
    ];
    const entry = {
      values: {
        name: "Riesling",
        ja: true,
        preis: 5,
        winzer: ["x", "y"],
        summe: 3,
        geheim: 9,
        ort: "Mosel",
        zuviel: "Nein",
      },
      links: { winzer: { targets: [{ id: "x", name: "Sander" }], hidden: 1 } },
      files: {
        bild: {
          files: [{ name: "a.png" }, { name: "b.png" }],
          hidden: 1,
          unavailable: 0,
        },
      },
    } as unknown as BaseEntry;
    expect(entryName(entry, fields, people)).toBe("Riesling");
    expect(entryName({ values: {} }, fields, people)).toBe("Ohne Namen");
    expect(entryPreview(entry, fields, people)).toBe(
      "5,00\u00a0€, Sander, a.png, b.png, 3",
    );
  });

  it("names the groups of a date by their period", () => {
    const field = { ...as("date"), id: "tag", name: "Tag" } as EntryField;
    for (const [value, interval, text] of [
      ["2027-01-03", "day", "03.01.2027"],
      ["2026-W53", "week", "KW 53, 2026"],
      ["2027-W01", "week", "KW 1, 2027"],
      ["2027-01", "month", "Januar 2027"],
      ["2027", "year", "2027"],
      [null, "week", "Ohne Wert"],
    ] as const) {
      expect(groupText(field, { value }, interval, [])).toBe(text);
    }
  });

  it("reads only texts from what was sent", () => {
    const read = (text: string) => {
      const form = new FormData();
      form.set("value", text);
      return readTexts(form, "value");
    };
    expect(read('{"A":["x\\r\\ny",""],"b":"x","c":[1]}')).toEqual({
      a: ["x\ny"],
    });
    expect(read("null")).toEqual({});
    expect(read("{")).toEqual({});
  });
});
