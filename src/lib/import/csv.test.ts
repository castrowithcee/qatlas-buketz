import { describe, expect, it } from "vitest";
import {
  CSV_DELIMITERS,
  CSV_MAX_COLUMNS,
  CsvError,
  decodeCsv,
  detectDelimiter,
  openCsv,
  readCsv,
} from "./csv";
import { IMPORT_MAX_TASKS } from "./format";

const read = (text: string, delimiter = "," as const) => [
  ...readCsv(text, delimiter),
];

describe("reading CSV", () => {
  it("detects every delimiter, also with a byte order mark and quoted names", () => {
    for (const delimiter of CSV_DELIMITERS) {
      const bytes = new TextEncoder().encode(
        `\uFEFF"Titel, kurz"${delimiter}Status\r\n"a${delimiter}b"${delimiter}open\r\n`,
      );
      const file = openCsv(decodeCsv(bytes));
      expect(file.delimiter).toBe(delimiter);
      expect(file.header).toEqual(["Titel, kurz", "Status"]);
      expect([...file.rows].map((row) => row.fields)).toEqual([
        [`a${delimiter}b`, "open"],
      ]);
    }
    expect(detectDelimiter("Titel\nA")).toBe(",");
    expect(openCsv("a;b\n1;2", ",").header).toEqual(["a;b"]);
  });

  it("counts physical lines over breaks in values and leaves out empty rows", () => {
    expect(read('a,b\n"1\r\n2\n3","x ""y"""\r\n\n,,\n4,\r5,6')).toEqual([
      { line: 1, fields: ["a", "b"], count: 2, broken: false },
      { line: 2, fields: ["1\r\n2\n3", 'x "y"'], count: 2, broken: false },
      { line: 7, fields: ["4", ""], count: 2, broken: false },
      { line: 8, fields: ["5", "6"], count: 2, broken: false },
    ]);
  });

  it("tells what is wrong", () => {
    expect(read('a,b\n"1"x,2\n')[1]).toMatchObject({ broken: true, count: 2 });
    expect(() => read('a\n"1\n2')).toThrow("line 2 is never closed");
    expect(() => decodeCsv(new Uint8Array([0x61, 0xe4, 0x62]))).toThrow(
      "not valid UTF-8",
    );
    expect(() => openCsv("\n\n")).toThrow("no header row");
    expect(() => openCsv("a,".repeat(CSV_MAX_COLUMNS))).toThrow("columns");
    const rows = openCsv(`a\n${"1\n".repeat(IMPORT_MAX_TASKS + 1)}`).rows;
    expect(() => [...rows]).toThrow(CsvError);
  });

  it("stays linear for input made to be slow", () => {
    const size = 2_000_000;
    const start = process.cpuUsage();
    for (const text of [
      `a\n"${'""'.repeat(size)}"`,
      `a\n${",".repeat(size)}x`,
      `a\n${"\n".repeat(size)}`,
      `a\nx${'"'.repeat(size)}`,
    ]) {
      const records = read(text);
      expect(records.length).toBeLessThanOrEqual(2);
      expect(records.at(-1)!.fields.length).toBeLessThanOrEqual(
        CSV_MAX_COLUMNS,
      );
    }
    expect(process.cpuUsage(start).user / 1_000).toBeLessThan(10_000);
  });
});
