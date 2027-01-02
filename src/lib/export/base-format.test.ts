import { describe, expect, it } from "vitest";
import type { BaseField, BaseFieldOption, ExportedEntry } from "@/lib/bases";
import { decodeCsv, openCsv } from "@/lib/import/csv";
import {
  accountsIn,
  csvHeader,
  csvRow,
  exportedEntry,
  exportedFields,
  exportedName,
  toColumn,
  type Column,
} from "./base-format";

const BASE = "base";
const OTHER = "andere";

function column(
  id: string,
  type: BaseField["type"],
  more: Partial<BaseField> = {},
  options: [id: string, name: string][] = [],
): Column {
  const field: BaseField = {
    ...{ id, tableId: "t", name: `Feld ${id}`, description: "", type },
    ...{ format: null, link: null, lookup: null, formula: null, label: null },
    ...{ usable: null, required: false, defaultValue: null, conversion: null },
    version: 1,
    ...more,
  };
  const named = options.map(([id, name]): BaseFieldOption => ({
    ...{ id, name, color: "blue", active: id !== "alt", version: 3 },
    icon: id === "neu" ? "wine" : null,
  }));
  return type === "lookup"
    ? toColumn(field, BASE, [], named)
    : toColumn(field, BASE, named);
}
const link = (
  kind: "entry" | "task",
  target: { baseId: string; tableId: string; fieldId: string | null } | null,
) => ({ link: { kind, multiple: true, target } });
const lookup = (
  baseId: string,
  type: BaseField["type"],
  aggregation: "list" | "sum" | null = "list",
) => ({
  lookup: {
    linkFieldId: "innen",
    aggregation,
    target: aggregation && { baseId, tableId: "t2", fieldId: "f2", type },
  },
});
const names = {
  tables: new Map([
    ["t2", { id: "t2", name: "Plätze", base: { id: OTHER, name: "Lager" } }],
  ]),
  fields: new Map([["f2", { id: "f2", name: "Regal" }]]),
};

const entry = (more: Partial<ExportedEntry>): ExportedEntry => ({
  ...{ id: "e1", tableId: "t", name: null, values: {}, version: 7 },
  ...{
    description: "",
    createdAt: "2026-01-02T03:04:05.000Z",
    createdBy: "p1",
  },
  ...{ updatedAt: "2026-02-03T04:05:06.000Z", updatedBy: null },
  attachments: { files: [], hidden: 0, unavailable: 0 },
  ...more,
});
const people = new Map([["p1", "Ada"]]);

describe("a field", () => {
  // With the field that lookups read through.
  const written = (one: Column, within: string | null = BASE) =>
    exportedFields(
      [one, column("innen", "link", link("entry", null))],
      within,
      names,
    )[0]!;

  it("has its options and settings, and none of what only the app needs", () => {
    expect(
      written(
        column("z", "single_select", { required: true, defaultValue: "neu" }, [
          ["neu", "Neu"],
          ["alt", "Alt"],
        ]),
      ),
    ).toEqual({
      ...{ id: "z", name: "Feld z", description: "", type: "single_select" },
      ...{ format: null, required: true, defaultValue: "neu" },
      options: [
        { id: "neu", name: "Neu", color: "blue", icon: "wine", active: true },
        { id: "alt", name: "Alt", color: "blue", active: false },
      ],
    });
    expect(written(column("k", "button", { label: "Los" }))).toMatchObject({
      type: "button",
      label: "Los",
    });
  });

  it("names what it leads to inside by id, outside by name and hidden not at all", () => {
    const at = (baseId: string) => ({ baseId, tableId: "t2", fieldId: "f2" });
    const { link: inside } = written(
      column("a", "link", link("entry", at(BASE))),
    );
    expect(inside).toEqual({
      ...{ kind: "entry", multiple: true, table: "t2", otherSide: "f2" },
    });
    const { link: outside } = written(
      column("b", "link", link("entry", at(OTHER))),
    );
    expect(outside).toEqual({
      ...{ kind: "entry", multiple: true, table: null, otherSide: null },
      outside: {
        base: { id: OTHER, name: "Lager" },
        table: { id: "t2", name: "Plätze" },
        field: { id: "f2", name: "Regal" },
      },
    });
    const { link: hidden } = written(column("c", "link", link("entry", null)));
    expect(hidden).toEqual({
      ...{ kind: "entry", multiple: true, table: null, otherSide: null },
    });

    expect(written(column("d", "lookup", lookup(BASE, "text"))).lookup).toEqual(
      {
        ...{ link: "innen", aggregation: "list", field: "f2" },
      },
    );
    expect(
      written(column("e", "lookup", lookup(OTHER, "text"))).lookup,
    ).toMatchObject({
      ...{ field: null, type: "text" },
      outside: { field: { name: "Regal" } },
    });
    expect(
      written(column("f", "lookup", lookup(OTHER, "text", null))).lookup,
    ).toEqual({ link: "innen", aggregation: null, field: null });
  });

  it("names all that it leads to when its table is alone in the file", () => {
    const at = { baseId: BASE, tableId: "t2", fieldId: "f2" };
    const field = column("a", "link", link("entry", at)).field;
    const alone = toColumn(field, null, []);
    expect(written(alone, null).link).toMatchObject({
      ...{ table: null, otherSide: null },
      outside: { table: { id: "t2", name: "Plätze" } },
    });
    expect(
      exportedEntry(
        entry({
          values: { a: ["x"] },
          links: { a: { targets: [{ id: "x", name: "Ziel" }], hidden: 0 } },
        }),
        [alone],
        people,
        true,
      ).values,
    ).toEqual({ a: [{ id: "x", name: "Ziel" }] });
    expect(
      written(column("d", "lookup", lookup(BASE, "text")), null).lookup,
    ).toMatchObject({ field: null, type: "text", outside: {} });
  });

  it("is no lookup any more when its link is in the trash", () => {
    const [field] = exportedFields(
      [column("w", "lookup", lookup(OTHER, "text", null))],
      BASE,
      names,
    );
    expect(field).toMatchObject({ type: "text", sourceType: "lookup" });
    expect(field).not.toHaveProperty("lookup");
  });

  it("has a formula as it is stored with the type of its results", () => {
    const formula = (result: unknown, stored: string | null = "{f1} * 2") =>
      written(
        column("f", "formula", {
          formula: { text: "Preis * 2", stored, result, kept: true },
        } as Partial<BaseField>),
      );
    const euro = { kind: "currency", currency: "EUR" };
    expect(formula({ kind: "number", format: euro })).toMatchObject({
      ...{ type: "number", sourceType: "formula", formula: "{f1} * 2" },
      format: euro,
    });
    const types = [
      { kind: "boolean" },
      { kind: "date", time: false },
      { kind: "date", time: true },
      { kind: "list", of: { kind: "text" } },
    ].map((result) => formula(result).type);
    expect(types).toEqual(["checkbox", "date", "datetime", "list"]);
    expect(formula(null, null)).toMatchObject({
      ...{ type: "text", sourceType: "formula", formula: null },
    });
  });
});

describe("an entry", () => {
  const columns = [
    column("name", "text"),
    column("leer", "text"),
    column("wandel", "text", {
      conversion: { from: "number", status: "running", total: 1, done: 0 },
    }),
    column(
      "innen",
      "link",
      link("entry", { baseId: BASE, tableId: "t2", fieldId: null }),
    ),
    column("aufgabe", "link", link("task", null)),
    column("dateien", "file"),
    column("werte", "lookup", lookup(OTHER, "multi_select"), [["o", "Holz"]]),
    column("wer", "lookup", lookup(OTHER, "person")),
    column("verdeckt", "lookup", lookup(OTHER, "text", null)),
    column("formel", "formula"),
    column("person", "person"),
    column("knopf", "button", { label: "Los" }),
  ];
  const full = entry({
    description: "Text",
    values: {
      ...{ name: "=1+1", innen: ["x"], aufgabe: ["a"], dateien: ["d"] },
      ...{ werte: ["o", "weg"], wer: ["p1"], person: "p1" },
    },
    links: {
      innen: { targets: [{ id: "x", name: "Ziel" }], hidden: 0 },
      aufgabe: { targets: [{ id: "a", name: null }], hidden: 2 },
    },
    files: {
      dateien: {
        files: [{ id: "d", name: "Bild.png" } as never],
        ...{ hidden: 1, unavailable: 3 },
      },
    },
    lookups: {
      werte: { hidden: 0, more: 4 },
      verdeckt: { hidden: 1, more: 0 },
    },
    formulas: { formel: { status: "unavailable" } },
    attachments: { files: [{ id: "b", name: "B" }], hidden: 1, unavailable: 0 },
  });

  it("tells empty from unknown and hidden only as a number", () => {
    expect(exportedEntry(full, columns, people, true)).toEqual({
      ...{ id: "e1", description: "Text" },
      values: {
        ...{ name: "=1+1", leer: null, innen: ["x"], dateien: ["d"] },
        aufgabe: [{ id: "a", name: null }],
        werte: [
          { id: "o", name: "Holz" },
          { id: "weg", name: null },
        ],
        ...{ wer: [{ id: "p1", name: "Ada" }], person: "p1" },
      },
      hidden: { aufgabe: 2, dateien: 1, verdeckt: 1 },
      more: { werte: 4 },
      unavailable: { dateien: 3 },
      formulas: { formel: { status: "unavailable" } },
      attachments: { files: ["b"], hidden: 1, unavailable: 0 },
      ...{ createdAt: "2026-01-02T03:04:05.000Z", createdBy: "p1" },
      ...{ updatedAt: "2026-02-03T04:05:06.000Z", updatedBy: null },
    });
    const plain = exportedEntry(entry({}), columns, people, false);
    expect(Object.keys(JSON.parse(JSON.stringify(plain)))).toEqual([
      ...["id", "description", "values"],
    ]);
    expect(accountsIn(full, columns)).toEqual(["p1", "p1"]);
  });

  it("does not call empty what is only hidden or in the trash", () => {
    const nothing = { files: [], hidden: 0, unavailable: 0 };
    const { values, hidden, unavailable } = exportedEntry(
      entry({
        links: { innen: { targets: [], hidden: 1 } },
        files: { dateien: { ...nothing, unavailable: 2 } },
      }),
      columns,
      people,
      true,
    );
    expect(values).not.toHaveProperty("innen");
    expect(values).not.toHaveProperty("dateien");
    expect(values).toMatchObject({ aufgabe: [], leer: null });
    expect({ hidden, unavailable }).toEqual({
      ...{ hidden: { innen: 1 }, unavailable: { dateien: 2 } },
    });
  });

  it("reads in the CSV with names, safe from a spreadsheet and back again", () => {
    const text = csvHeader(columns) + csvRow(full, columns, people);
    expect(text).toContain(`"'=1+1"`);
    const { header, rows, isOwn } = openCsv(decodeCsv(Buffer.from(text)));
    expect(isOwn).toBe(true);
    expect(header).toEqual([
      "ID (Qatlas One CSV 1)",
      ...columns.slice(0, -1).map(({ field }) => field.name),
      ...["Beschreibung", "Verborgene Werte"],
    ]);
    expect([...rows].map(({ fields }) => fields)).toEqual([
      [
        ...["e1", "=1+1", "", "", "Ziel", "Ohne Namen", "Bild.png", "Holz"],
        ...["Ada", "", "", "Ada", "Text", "4"],
      ],
    ]);
  });

  it("has numbers and yes or no as people write them", () => {
    const some = [
      column("zahl", "number"),
      column("ja", "checkbox"),
      column("mehrere", "multi_select", {}, [
        ["a", "Eins|Zwei"],
        ["b", "Drei"],
      ]),
    ];
    const row = csvRow(
      entry({ values: { zahl: -1234.5, ja: false, mehrere: ["a", "b"] } }),
      some,
      people,
    );
    expect(row).toBe(`"e1";"'-1234,5";"nein";"Eins\\|Zwei|Drei";""\r\n`);
    expect(csvHeader(some)).not.toContain("Verborgene");
  });
});

it("the name of an account fits the format, which has a limit for it", () => {
  expect(exportedName(` ${"ä".repeat(300)}`)).toBe("ä".repeat(200));
  expect(exportedName(`${"a".repeat(199)}😀`)).toHaveLength(200);
  expect(exportedName(`${"a".repeat(199)}😀`).isWellFormed()).toBe(true);
  expect(exportedName("  ")).toBe("Ohne Namen");
});
