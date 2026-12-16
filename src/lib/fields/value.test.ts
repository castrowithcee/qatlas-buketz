import { describe, expect, it } from "vitest";
import {
  checkFieldValue,
  FIELD_TYPES,
  TEXT_VALUE_MAX_LENGTH,
  type FieldType,
} from "./value";

const A = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const B = "1b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const PERSON = "2b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const UNKNOWN = "3b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const check = (type: FieldType, raw: unknown) =>
  checkFieldValue(type, raw, {
    optionIds: new Set([A, B]),
    accountIds: new Set([PERSON]),
  });

const cases: Record<
  FieldType,
  { accepted: [unknown, unknown][]; refused: unknown[] }
> = {
  text: {
    accepted: [
      [" Hallo ", " Hallo "],
      ["0", "0"],
      ["", null],
      [" \n", null],
    ],
    refused: [
      1,
      true,
      ["a"],
      {},
      "a\0b",
      "\ud800",
      "x".repeat(TEXT_VALUE_MAX_LENGTH + 1),
    ],
  },
  number: {
    accepted: [
      [0, 0],
      [-0, 0],
      [-1.5, -1.5],
    ],
    refused: ["1", "", NaN, Infinity, true, [1]],
  },
  date: {
    accepted: [["2028-02-29", "2028-02-29"]],
    refused: [
      "2027-02-29",
      "2027-13-01",
      "2027-1-1",
      "0000-01-01",
      "2027-01-01T00:00:00Z",
      "",
      20270101,
    ],
  },
  checkbox: {
    accepted: [
      [true, true],
      [false, false],
    ],
    refused: ["true", 0, 1, ""],
  },
  single_select: {
    accepted: [
      [A, A],
      [A.toUpperCase(), A],
    ],
    refused: [UNKNOWN, PERSON, [A], "", 1],
  },
  multi_select: {
    accepted: [
      [
        [B, A, B],
        [B, A],
      ],
      [[], null],
    ],
    refused: [A, [A, UNKNOWN], [1], {}],
  },
  person: {
    accepted: [[PERSON, PERSON]],
    refused: [UNKNOWN, A, [PERSON], ""],
  },
};

describe.each(FIELD_TYPES)("checkFieldValue for %s", (type) => {
  it("accepts and normalizes", () => {
    for (const [raw, value] of cases[type].accepted) {
      expect(check(type, raw), JSON.stringify(raw)).toEqual({
        ok: true,
        value,
      });
    }
    expect(check(type, null)).toEqual({ ok: true, value: null });
  });

  it("refuses everything else", () => {
    for (const raw of [...cases[type].refused, undefined]) {
      expect(check(type, raw).ok, JSON.stringify(raw)).toBe(false);
    }
  });
});
