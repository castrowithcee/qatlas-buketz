import { describe, expect, it } from "vitest";
import type { BaseField, BaseFieldOption } from "@/lib/bases";
import { csvHeader, csvRow, toColumn } from "@/lib/export/base-format";
import type { SkippedRow } from "../columns";
import { decodeCsv } from "../csv";
import {
  analyzeBaseCsv,
  readBaseCsv,
  type AnalyzedColumn,
  type BaseCsvOptions,
} from "./csv";
import { structureSchema } from "./format";

const GERMAN = [
  "ID;Name;Stück;Preis;Rabatt;Gekauft;Aktiv;Zustand;Postleitzahl;Kontakt;Seite",
  "7;Bohrer;3;1.234,56 €;12 %;31.12.2026;Ja;Gut;01099;a@example.test;https://quelle.test/a",
  '8;"Säge; groß";12;0,5 €;7,5 %;1.2.2027;Nein;Defekt;80331;b@example.test;https://quelle.test/b',
  "9;Hammer;;-3 €;;2027-03-04;ja;Gut;01099;;",
  "10;Zange;4;1.000 €;1 %;;nein;Gut;10115;;",
  "11;Feile;5;2 €;2 %;;;Defekt;10115;;",
  "12;Bohle;6;3 €;3 %;;;Defekt;10115;;",
].join("\r\n");

const typesOf = (columns: AnalyzedColumn[]) =>
  Object.fromEntries(
    columns.map(({ name, to, type, format }) => [
      name,
      to === "field" ? (format ? { type, format } : type) : to,
    ]),
  );

/** Reads the file with what its analysis suggests. */
function read(text: string, change: Partial<BaseCsvOptions> = {}) {
  const analysis = analyzeBaseCsv(text, change.delimiter);
  const skipped: SkippedRow[] = [];
  const result = readBaseCsv(
    text,
    { ...analysis, listSeparator: ",", tableName: "Geräte", ...change },
    () => "row",
  );
  return {
    ...result,
    skipped,
    rows: [...result.entries((row) => skipped.push(row))],
  };
}

describe("the analysis", () => {
  it("tells delimiter, separators and types of a German file", () => {
    const analysis = analyzeBaseCsv(decodeCsv(Buffer.from(`\ufeff${GERMAN}`)));
    expect(analysis).toMatchObject({
      delimiter: ";",
      rows: 6,
      decimalSeparator: ",",
    });
    expect(typesOf(analysis.columns)).toEqual({
      ID: "originId",
      Name: "text",
      Stück: "number",
      Preis: { type: "number", format: { kind: "currency", currency: "EUR" } },
      Rabatt: { type: "number", format: { kind: "percent" } },
      Gekauft: "date",
      Aktiv: "checkbox",
      Zustand: "single_select",
      // The zeros in front would be lost.
      Postleitzahl: "text",
      Kontakt: "email",
      Seite: "url",
    });
    expect(analysis.columns[3]!.examples).toEqual([
      "1.234,56 €",
      "0,5 €",
      "-3 €",
    ]);
  });

  it("tells the separators of an English file from its values", () => {
    const analysis = analyzeBaseCsv(
      'Name,Price,Day\nA,1.25,12/31/2026\nB,"1,234.5",1/2/2027',
    );
    expect(analysis).toMatchObject({
      decimalSeparator: ".",
      slashDates: "mm/dd/yyyy",
    });
    expect(typesOf(analysis.columns)).toMatchObject({
      Price: "number",
      Day: "date",
    });
  });

  it.each([
    ["phone numbers", `${"+49"}301\n${"+49"}302`],
    ["numbers of accounts", "12345678901234567\n12345678901234568"],
    ["mixed units", "1 €\n2 $"],
    ["a date with a time", "31.12.2026 14:00\n1.1.2027 08:00"],
    ["nothing", " \n "],
  ])("keeps %s as text", (_, cells) => {
    const { columns } = analyzeBaseCsv(
      `Name;X\n${cells
        .split("\n")
        .map((cell) => `A;${cell}`)
        .join("\n")}`,
    );
    expect(columns[1]!.type).toBe("text");
  });

  it("suggests ids only when every row has another one", () => {
    const to = (text: string) => analyzeBaseCsv(text).columns[0]!.to;
    expect(to("id,n\n1,a\n2,b")).toBe("originId");
    expect(to("id,n\n1,a\n1,b")).toBe("field");
    expect(to("id,n\n1,a\n,b")).toBe("field");
  });
});

describe("the entries", () => {
  it("come in the open format", () => {
    const { structure, rows, skipped, missingOriginId } = read(GERMAN);
    expect(skipped).toEqual([]);
    expect(missingOriginId).toBe(false);
    expect(rows[0]).toEqual({
      id: "7",
      values: {
        Name: "Bohrer",
        Stück: 3,
        Preis: 1234.56,
        Rabatt: 12,
        Gekauft: "2026-12-31",
        Aktiv: true,
        Zustand: "Gut",
        Postleitzahl: "01099",
        Kontakt: "a@example.test",
        Seite: "https://quelle.test/a",
      },
    });
    expect(rows[1]!.values).toMatchObject({
      Name: "Säge; groß",
      Preis: 0.5,
      Gekauft: "2027-02-01",
      Aktiv: false,
    });
    expect(rows[2]!.values).toMatchObject({ Stück: null, Rabatt: null });
    expect(
      structure.tables[0]!.fields.find(({ id }) => id === "Zustand")!.options,
    ).toEqual([
      { id: "Gut", name: "Gut" },
      { id: "Defekt", name: "Defekt" },
    ]);
    expect(
      structureSchema.safeParse({
        format: "qatlas-one-base",
        formatVersion: 1,
        source: "x",
        ...structure,
      }).success,
    ).toBe(true);
  });

  it("keep a value that does not fit its column as text", () => {
    const { rows } = read("N;Z;D\nA;viel;morgen", {
      columns: [
        { column: 1, to: "field", type: "text" },
        { column: 2, to: "field", type: "number" },
        { column: 3, to: "field", type: "date" },
      ],
    });
    expect(rows).toEqual([
      { id: "row-2", values: { N: "A", Z: "viel", D: "morgen" } },
    ]);
  });

  it("split options and name persons", () => {
    const { rows, structure, unmappedColumns, missingOriginId } = read(
      "N;Arten;Wer;Text;Rest\nA;Holz| Metall |Holz;Erika  Beispiel;Mehr;x\nB;;Max Muster;;",
      {
        listSeparator: "|",
        columns: [
          { column: 1, to: "field", type: "text", name: "Titel" },
          { column: 2, to: "field", type: "multi_select" },
          { column: 3, to: "field", type: "person" },
          { column: 4, to: "description" },
        ],
      },
    );
    expect(unmappedColumns).toEqual(["Rest"]);
    expect(missingOriginId).toBe(true);
    expect(structure.tables[0]!.fields[0]).toMatchObject({
      id: "N",
      name: "Titel",
    });
    expect(structure.persons.map(({ id }) => id)).toEqual([
      "Erika Beispiel",
      "Max Muster",
    ]);
    expect(rows).toEqual([
      {
        id: "row-2",
        description: "Mehr",
        values: { N: "A", Arten: ["Holz", "Metall"], Wer: "Erika Beispiel" },
      },
      {
        id: "row-3",
        description: "",
        values: { N: "B", Arten: null, Wer: "Max Muster" },
      },
    ]);
  });

  it("leave out rows that are no entry, with line and reason", () => {
    const { rows, skipped } = read(
      'id;n\n1;a\n2\n1;b\n;c\n3;"d"x\n4;"zwei\nZeilen"\n5;e',
      {
        columns: [
          { column: 1, to: "originId" },
          { column: 2, to: "field", type: "text" },
        ],
      },
    );
    expect(rows.map(({ id }) => id)).toEqual(["1", "4", "5"]);
    expect(skipped).toEqual([
      {
        line: 3,
        column: null,
        name: null,
        reason: "Expected 2 values, found 1.",
      },
      { line: 4, column: 1, name: "id", reason: "It is there twice." },
      {
        line: 5,
        column: 1,
        name: "id",
        reason: expect.stringContaining("1 to"),
      },
      {
        line: 6,
        column: null,
        name: null,
        reason: "Text follows a closing quote.",
      },
    ]);
  });

  it("give columns of the same name different ids", () => {
    const { structure } = read("A;A;\n1;2;3");
    expect(structure.tables[0]!.fields.map(({ id }) => id)).toEqual([
      "A",
      "A (2)",
      "column",
    ]);
  });

  it.each([
    [[{ column: 4, to: "field", type: "text" }], "columns.0.column"],
    [
      [
        { column: 1, to: "field", type: "text" },
        { column: 1, to: "field", type: "text" },
      ],
      "columns.1.column",
    ],
    [[{ column: 1, to: "originId" }], "columns"],
  ] as const)("refuse columns that do not work: %j", (columns, field) => {
    expect(() => read("a;b\n1;2", { columns: [...columns] })).toThrow(
      expect.objectContaining({ field }),
    );
  });

  it("have a limit for options, not for text", () => {
    const text = `a;b\n${Array.from({ length: 1001 }, (_, i) => `x;o${i}`).join("\n")}`;
    const as = (type: "single_select" | "text") => () =>
      read(text, {
        columns: [
          { column: 1, to: "field", type: "text" },
          { column: 2, to: "field", type },
        ],
      });
    expect(as("single_select")).toThrow(
      expect.objectContaining({ field: "columns.1.type" }),
    );
    expect(as("text")().rows).toHaveLength(1001);
  });
});

describe("the CSV export of a base", () => {
  const field = (id: string, type: BaseField["type"]): BaseField => ({
    ...{ id, tableId: "t", name: id, description: "", type },
    ...{ format: null, link: null, lookup: null, formula: null, label: null },
    ...{ usable: null, required: false, defaultValue: null, conversion: null },
    version: 1,
  });
  const option = (id: string, name: string): BaseFieldOption => ({
    ...{ id, name, color: "blue", icon: null, active: true, version: 1 },
  });
  const columns = [
    toColumn(field("Name", "text"), null, []),
    toColumn(field("Tags", "multi_select"), null, [
      option("1", "a|b"),
      option("2", "c\\d"),
    ]),
  ];
  const text =
    csvHeader(columns) +
    csvRow(
      {
        ...{ id: "e1", tableId: "t", name: null, version: 1 },
        values: { Name: "=1+1", Tags: ["1", "2"] },
        ...{ description: "", createdAt: "", createdBy: null },
        ...{ updatedAt: "", updatedBy: null },
        attachments: { files: [], hidden: 0, unavailable: 0 },
      },
      columns,
      new Map(),
    );

  it("comes back as it was written", () => {
    const content = decodeCsv(Buffer.from(text));
    const analysis = analyzeBaseCsv(content);
    expect(analysis.listSeparator).toBe("|");
    expect(analysis.columns[0]).toMatchObject({ to: "originId" });
    const read = readBaseCsv(
      content,
      {
        ...analysis,
        listSeparator: analysis.listSeparator!,
        tableName: "T",
        columns: [
          { column: 1, to: "originId" },
          { column: 2, to: "field", type: "text" },
          { column: 3, to: "field", type: "multi_select" },
        ],
      },
      () => "row",
    );
    const [entry] = [...read.entries(() => {})];
    expect(entry).toMatchObject({
      id: "e1",
      values: { Name: "=1+1", Tags: ["a|b", "c\\d"] },
    });
  });

  it("leaves any other file as it was", () => {
    expect(analyzeBaseCsv("ID;Tags\n1;a|b\n").listSeparator).toBeUndefined();
  });
});
