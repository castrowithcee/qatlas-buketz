import { setFlagsFromString } from "node:v8";
import { describe, expect, it, vi } from "vitest";
import {
  BUKETZ_CSV_MARKER,
  joinList,
  protectCell,
  splitList,
  unprotectCell,
} from "./buketz-csv";
import { convertCsv, type CsvOptions } from "./columns";
import { openCsv } from "./csv";

const START = /^[=+\-@\t\r]/;
const PARTS = [..."=+-@'\t\r\n ,;|\\\"a1", "\r\n", "- ", "＝"];

/** Every string of the parts up to a length, then longer ones from a fixed seed. */
function* samples() {
  for (const a of PARTS) {
    for (const b of PARTS) for (const c of PARTS) yield a + b + c;
  }
  let seed = 1;
  const next = () => (seed = (seed * 48271) % 2147483647);
  for (let i = 0; i < 3000; i++) {
    yield Array.from(
      { length: next() % 20 },
      () => PARTS[next() % PARTS.length],
    ).join("");
  }
}

// First in the file: V8 keeps what a pattern of the same text was compiled to.
it("reads a very long entry of a list also in a process that has compiled many patterns", async () => {
  // V8 does the same by itself after about a megabyte of compiled patterns.
  setFlagsFromString("--no-regexp-optimization");
  try {
    vi.resetModules();
    const { splitList } = await import("./buketz-csv");
    const long = "a".repeat(8_000_000);
    const entries = splitList(`b|${long}\\||c`);
    expect(entries.map((entry) => entry.length)).toEqual([1, 8_000_001, 1]);
    expect(entries[1] === `${long}|`).toBe(true);
  } finally {
    setFlagsFromString("--regexp-optimization");
  }
});

describe("the protection against formulas", () => {
  it("is taken back exactly and leaves no formula at a start", () => {
    // Also not where a wrong delimiter would start a cell. One assertion, thousands are slow.
    const broken = [...samples()].filter((value) => {
      const cell = protectCell(value);
      return (
        unprotectCell(cell) !== value ||
        START.test(cell) ||
        /[,;\t][=+\-@]/.test(cell)
      );
    });
    expect(broken).toEqual([]);
  });

  it("keeps lists whole", () => {
    const names = ["a|b", "c\\", "\\|", "d, e"];
    expect(splitList(joinList(names))).toEqual(names);
    expect(splitList("")).toEqual([]);
    expect(splitList("|a||b\\|\\\\|\\\nc|\\")).toEqual(["a", "b|\\", "\nc"]);
  });

  const options: CsvOptions = {
    source: "test",
    columns: [
      { column: 1, to: "originId" },
      { column: 2, to: "title" },
      { column: 3, to: "labels" },
      { column: 4, to: "planned" },
      { column: 5, to: "customField", type: "number" },
    ],
    dateFormat: "yyyy-mm-dd",
    listSeparator: ",",
    decimalSeparator: ".",
    priorityValues: [],
    booleanValues: [],
  };
  const file = (id: string, cells: string[]) =>
    `${[id, "Titel", "Etiketten", "Geplant", "'=Zahl"].join(";")}\n${cells.join(";")}\n`;

  it("is taken back by the import of a file of Buketz", () => {
    const text = file(BUKETZ_CSV_MARKER, [
      "1",
      "'=1+1",
      "a\\|b|c, d",
      "2026-03-01T09:00:00.000Z Europe/Berlin",
      "'-1e+21",
    ]);
    expect(openCsv(text).header[4]).toBe("=Zahl");
    expect(convertCsv(text, options, () => "x").file.tasks[0]).toEqual({
      id: "1",
      title: "=1+1",
      labels: ["a|b", "c, d"],
      planned: { at: "2026-03-01T09:00:00.000Z", timeZone: "Europe/Berlin" },
      customFields: [{ name: "=Zahl", value: -1e21 }],
    });
  });

  it("changes no other file", () => {
    const text = file("ID", ["1", "'=1+1", "a|b,c", "", "1"]);
    expect(openCsv(text).header[4]).toBe("'=Zahl");
    expect(convertCsv(text, options, () => "x").file.tasks[0]).toMatchObject({
      title: "'=1+1",
      labels: ["a|b", "c"],
    });
  });
});
