import { expect, it } from "vitest";
import { readTsv, writeTsv } from "./tsv";

it.each([
  [
    "a\tb\r\nc\td\r\n",
    [
      ["a", "b"],
      ["c", "d"],
    ],
  ],
  ["allein", [["allein"]]],
  ["", [[""]]],
  ["a\t\t", [["a", "", ""]]],
  ["a\n\nb", [["a"], [""], ["b"]]],
  // Quoted as spreadsheets do it, with a tab, a line break and quotes within.
  ['"a\tb"\t"c\nd"\t"sagt ""ja"""', [["a\tb", "c\nd", 'sagt "ja"']]],
  // Quotes that are only text.
  ['"Berta" GmbH\t5" breit', [['"Berta" GmbH', '5" breit']]],
  ['"offen\tb', [['"offen', "b"]]],
])("reads %j", (text, rows) => {
  expect(readTsv(text)).toEqual(rows);
});

it("reads what it wrote", () => {
  for (const rows of [
    [["a"]],
    [[""], [""]],
    [
      ["a", ""],
      ["", ""],
    ],
    [
      ['"', '""', "\t", "\n", 'a"b'],
      [" x ", "ä", "1.234,5\u00a0€", "", ""],
    ],
  ]) {
    expect(readTsv(writeTsv(rows))).toEqual(rows);
  }
});
