import { describe, expect, it } from "vitest";
import {
  BASE_FIELD_TYPES,
  checkFieldValue,
  COMPUTED_FIELD_TYPES,
  EMAIL_VALUE_MAX_LENGTH,
  LONG_TEXT_VALUE_MAX_LENGTH,
  MAX_ENTRY_FILES,
  MAX_LINKS,
  URL_VALUE_MAX_LENGTH,
  FIELD_TYPES,
  TEXT_VALUE_MAX_LENGTH,
  type BaseFieldType,
  type FieldType,
} from "./value";

const A = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const B = "1b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const PERSON = "2b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const UNKNOWN = "3b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const check = (type: BaseFieldType, raw: unknown) =>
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

describe("the types of bases alone", () => {
  const accepted: [BaseFieldType, unknown, unknown][] = [
    ["long_text", "a\nb", "a\nb"],
    ["long_text", "x".repeat(TEXT_VALUE_MAX_LENGTH + 1), expect.any(String)],
    ["long_text", " \n", null],
    ["url", " https://example.org/a?b=1 ", "https://example.org/a?b=1"],
    ["url", "HTTP://localhost:80", "HTTP://localhost:80"],
    ["url", "", null],
    ["email", " a.b+c@example.org ", "a.b+c@example.org"],
    ["email", null, null],
    ["link", [B.toUpperCase(), UNKNOWN, B], [B, UNKNOWN]],
    ["link", [], null],
    ["link", null, null],
    ["file", [B.toUpperCase(), UNKNOWN, B], [B, UNKNOWN]],
    ["file", [], null],
    ["file", null, null],
  ];
  const refused: [BaseFieldType, unknown][] = [
    ["long_text", "x".repeat(LONG_TEXT_VALUE_MAX_LENGTH + 1)],
    ["long_text", "a\0"],
    ["url", "ftp://example.org"],
    ["url", "javascript:alert(1)"],
    ["url", "example.org"],
    ["url", "https:example.org"],
    ["url", "https://exa mple.org"],
    ["url", `https://example.org/${"x".repeat(URL_VALUE_MAX_LENGTH)}`],
    ["url", 1],
    ["email", "a@b"],
    ["email", "a b@example.org"],
    ["email", "a@@example.org"],
    ["email", "a\0@example.org"],
    ["email", `${"x".repeat(EMAIL_VALUE_MAX_LENGTH)}@example.org`],
    ["link", A],
    ["link", [A, "me"]],
    ["link", [1]],
    ["link", Array(MAX_LINKS + 1).fill(A)],
    ["file", A],
    ["file", ["plan.pdf"]],
    ["file", Array(MAX_ENTRY_FILES + 1).fill(A)],
  ];

  it("accepts and normalizes", () => {
    for (const [type, raw, value] of accepted) {
      expect(check(type, raw), `${type} ${raw}`).toEqual({ ok: true, value });
    }
  });

  it("refuses everything else, and every write of a computed one", () => {
    for (const [type, raw] of refused) {
      expect(check(type, raw).ok, `${type} ${raw}`).toBe(false);
    }
    for (const type of COMPUTED_FIELD_TYPES) {
      for (const raw of [null, "2027-01-01", PERSON]) {
        expect(check(type, raw).ok, type).toBe(false);
      }
    }
  });

  it("takes nothing for a button, not even the empty value", () => {
    for (const raw of [null, "", true, []]) {
      expect(check("button", raw).ok).toBe(false);
    }
  });

  it("are not those of task fields", () => {
    expect(BASE_FIELD_TYPES.filter((type) => !isTaskType(type))).toEqual([
      "long_text",
      "url",
      "email",
      ...COMPUTED_FIELD_TYPES,
      "link",
      "file",
      "button",
    ]);
  });
});

const isTaskType = (type: BaseFieldType) =>
  (FIELD_TYPES as readonly FieldType[]).includes(type as FieldType);
