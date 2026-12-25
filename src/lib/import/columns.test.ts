import { setFlagsFromString } from "node:v8";
import { describe, expect, it, vi } from "vitest";
import { csvImportSchema } from "@/lib/api/endpoints/uebernahme";
import { BUKETZ_CSV_MARKER } from "./buketz-csv";
import { analyzeCsv, convertCsv, type CsvColumn } from "./columns";

const file = Buffer.from("x").toString("base64");
const convert = (
  text: string,
  columns: CsvColumn[],
  more: Record<string, unknown> = {},
) => {
  const options = csvImportSchema.parse({
    file,
    source: "tabelle",
    columns,
    ...more,
  });
  return convertCsv(text, options, () => "neu");
};
const title: CsvColumn = { column: 1, to: "title" };
const id: CsvColumn = { column: 2, to: "originId" };

describe("analyzing", () => {
  it("suggests by the names of the columns and shows a few values", () => {
    const result = analyzeCsv(
      `Titel;Fällig;ID;Due date;Kunde\n${"A;;1;;x\n".repeat(5)}`,
    );
    expect(result).toMatchObject({ delimiter: ";", rows: 5 });
    expect(result.columns.map((c) => c.suggestion)).toEqual([
      "title",
      "deadline",
      "originId",
      null,
      null,
    ]);
    expect(result.columns[0]!.examples).toEqual(["A", "A", "A"]);
    expect(result.columns[1]!.examples).toEqual([]);
  });
});

describe("translating rows", () => {
  it("refuses very long numbers and dates also in a process that has compiled many patterns", async () => {
    // V8 does the same by itself after about a megabyte of compiled patterns.
    setFlagsFromString("--no-regexp-optimization");
    try {
      vi.resetModules();
      const { convertCsv } = await import("./columns");
      const digits = "9".repeat(8_000_000);
      const cells = (header: string, number: string, date: string) =>
        convertCsv(
          `T;${header};N;D\nA;1;${number};${date}\nB;2;1;`,
          csvImportSchema.parse({
            file,
            source: "tabelle",
            delimiter: ";",
            columns: [
              title,
              id,
              { column: 3, to: "customField", type: "number" },
              { column: 4, to: "planned" },
            ],
          }),
          () => "neu",
        ).csv.skipped.map(({ column, reason }) => [column, reason]);
      const number = expect.stringMatching(/^Not a number/);
      const date = expect.stringMatching(/^Not a date/);
      expect(cells("ID", digits, "2026-01-01")).toEqual([[3, number]]);
      expect(cells("ID", `${digits}x`, "2026-01-01")).toEqual([[3, number]]);
      expect(cells("ID", `0.${digits}`, "2026-01-01")).toEqual([]);
      for (const text of [
        `2026-01-01T10:00:00.${digits}Z`,
        `2026-01-01T10:00:00Z ${digits}`,
      ]) {
        expect(cells("ID", "1", text)).toEqual([[4, date]]);
        expect(cells(BUKETZ_CSV_MARKER, "1", text)).toEqual([[4, date]]);
      }
    } finally {
      setFlagsFromString("--regexp-optimization");
    }
  });

  it.each([
    ["1", 1],
    ["+1,5", 1.5],
    ["-0,25", -0.25],
    [",5", null],
    ["1,", null],
    ["1,2,3", null],
    ["1.5", null],
    ["+-1", null],
    ["1e3", null],
    ["-", null],
  ])("takes %s as the number %s", (text, value) => {
    const { file } = convert(
      `T;ID;N\nA;1;${text}\nB;2;`,
      [title, id, { column: 3, to: "customField", type: "number" }],
      { decimalSeparator: ",", delimiter: ";" },
    );
    expect(file.tasks.find(({ id }) => id === "1")?.customFields ?? []).toEqual(
      value === null ? [] : [{ name: "N", value }],
    );
  });

  it("fills every property and keeps 0, empty and false apart", () => {
    const columns: CsvColumn[] = [
      title,
      id,
      { column: 3, to: "description" },
      { column: 4, to: "status" },
      { column: 5, to: "priority" },
      { column: 6, to: "labels" },
      { column: 7, to: "planned" },
      { column: 8, to: "deadline" },
      { column: 9, to: "milestone" },
      { column: 10, to: "parent" },
      { column: 11, to: "blockedBy" },
      { column: 12, to: "customField", type: "number" },
      { column: 13, to: "customField", type: "boolean", name: "Fertig" },
      { column: 14, to: "customField", type: "list" },
      { column: 15, to: "customField", type: "date" },
      { column: 16, to: "type" },
      { column: 17, to: "assignee" },
    ];
    const { file, csv } = convert(
      [
        "T;ID;B;S;P;L;Start;Ende;M;Eltern;Wartet;Aufwand;F;Orte;Am;Art;Wer;Rest",
        'A;1;"eins\nzwei";Offen;Hoch;a, b;02.03.2026;02.03.2026 14:30;ja;;;0;nein;"x,y";01.02.2026;Bug;mia;r',
        "B;2;;;;;;;;1;1;;;;;;;",
        "C;3;;;P1;;;;;;;1,5;falsch;;;;;",
      ].join("\n"),
      columns,
      {
        dateFormat: "dd.mm.yyyy",
        timeZone: "Europe/Berlin",
        decimalSeparator: ",",
        priorityValues: [{ source: "p1", priority: "urgent" }],
      },
    );
    expect(csv).toEqual({
      unmappedColumns: ["Rest"],
      missingOriginId: false,
      skipped: [],
    });
    const [a, b, c] = file.tasks;
    expect(a).toEqual({
      id: "1",
      title: "A",
      description: "eins\nzwei",
      status: "Offen",
      priority: "high",
      labels: ["a", "b"],
      planned: { date: "2026-03-02" },
      deadline: { at: "2026-03-02T13:30:00.000Z", timeZone: "Europe/Berlin" },
      milestone: true,
      parent: null,
      blockedBy: [],
      type: "Bug",
      assignee: "mia",
      customFields: [
        { name: "Aufwand", value: 0 },
        { name: "Fertig", value: false },
        { name: "Orte", value: ["x", "y"] },
        { name: "Am", value: "2026-02-01" },
      ],
    });
    expect(b).toMatchObject({
      parent: "1",
      blockedBy: ["1"],
      description: "",
      priority: "none",
      type: null,
      assignee: null,
      planned: null,
      customFields: [
        { name: "Aufwand", value: null },
        { name: "Fertig", value: null },
        { name: "Orte", value: [] },
        { name: "Am", value: null },
      ],
    });
    expect(b).not.toHaveProperty("status");
    expect(b!.milestone).toBe(false);
    expect(c!.priority).toBe("urgent");
    expect(c!.customFields!.slice(0, 2)).toEqual([
      { name: "Aufwand", value: 1.5 },
      { name: "Fertig", value: false },
    ]);
  });

  it("leaves out wrong rows with their line, column and reason", () => {
    const { file, csv } = convert(
      [
        "Titel,ID,Termin,Prio,Zahl",
        '"A\nA",1,,,',
        ",2,,,",
        "B,3",
        "C,4,2026-02-30,,",
        "D,5,,sehr,",
        'E,6,,,"1.000,5"',
        "F,7,,,",
        "G,7,,,",
        "H,,,,",
        "I,9,2026-01-01 10:00,,",
        "J\0,10,,,",
        "K,11,,,",
      ].join("\n"),
      [
        title,
        id,
        { column: 3, to: "planned" },
        { column: 4, to: "priority" },
        { column: 5, to: "customField", type: "number" },
      ],
    );
    // The format makes one line of a title.
    expect(file.tasks.map((task) => task.title)).toEqual(["A A", "F", "K"]);
    expect(csv.skipped.map((s) => [s.line, s.column, s.name])).toEqual([
      [4, 1, "Titel"],
      [5, null, null],
      [6, 3, "Termin"],
      [7, 4, "Prio"],
      [8, 5, "Zahl"],
      [10, 2, "ID"],
      [11, 2, "ID"],
      [12, 3, "Termin"],
      [13, 1, "Titel"],
    ]);
    for (const { reason } of csv.skipped) expect(reason).not.toBe("");
    expect(csv.skipped[1]!.reason).toBe("Expected 5 values, found 2.");
  });

  it("makes ids of its own without a column for them", () => {
    const { file, csv } = convert("Titel\nA\nA", [title]);
    expect(file.tasks.map((task) => task.id)).toEqual(["neu-2", "neu-3"]);
    expect(csv.missingOriginId).toBe(true);
  });

  it("refuses a mapping or a file that cannot work", () => {
    for (const [columns, message] of [
      [[{ column: 1, to: "description" }], "mapped to title"],
      [[title, { column: 1, to: "status" }], "mapped twice"],
      [[title, { column: 2, to: "title" }], "mapped to it already"],
      [[title, { column: 3, to: "status" }], "no such column"],
      [[title, { column: 2, to: "parent" }], "originId"],
      [[title, { column: 2, to: "blockedBy" }], "originId"],
    ] as [CsvColumn[], string][]) {
      expect(() => convert("a,b\n1,2", columns)).toThrow(message);
    }
    expect(() => convert("a\n", [title])).toThrow("no data row");
    expect(() => convert('a,b\n" ",2', [title])).toThrow(
      "No row of the file can be imported. The first problem is in line 2, column 1",
    );
    expect(() => convert("a\n1", [title], { source: " " })).toThrow();
  });

  it("checks the settings", () => {
    const base = { file, source: "s", columns: [title] };
    expect(csvImportSchema.safeParse(base).success).toBe(true);
    for (const wrong of [
      { timeZone: "+01:00" },
      { dateFormat: "d.m.y" },
      { delimiter: "|" },
      { file: "kein base64!" },
    ]) {
      expect(csvImportSchema.safeParse({ ...base, ...wrong }).success).toBe(
        false,
      );
    }
    const large = Buffer.alloc(6_000_000, "a").toString("base64");
    expect(csvImportSchema.safeParse({ ...base, file: large }).success).toBe(
      true,
    );
  });
});
