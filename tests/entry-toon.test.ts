import { decode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { expandEntries } from "./expand-entries";
import { compactEntries } from "@/lib/api/entry-toon";
import { formattedResponse } from "@/lib/api/query";

const id = (n: number) =>
  `${(0x3f1c2a70 + n * 7919).toString(16)}-6f0e-4f0a-8f5b-${(0x3f1c2a7d9e10 + n * 104729).toString(16)}`;

async function answers(body: Record<string, unknown>) {
  const answer = (query: string) =>
    formattedResponse(
      new Request(`http://app.test/entries${query}`),
      body,
      compactEntries,
    );
  const json = await answer("").text();
  const toon = await answer("?format=toon").text();
  return { json, toon };
}

async function same(data: unknown[], more: Record<string, unknown> = {}) {
  const { json, toon } = await answers({ data, nextCursor: "eyJ9", ...more });
  expect(expandEntries(decode(toon))).toStrictEqual(JSON.parse(json));
  return toon;
}

const [text, number, many, link, file, formula] = [1, 2, 3, 4, 5, 6].map(
  id,
) as [string, string, string, string, string, string];

describe("TOON of the entries of a base", () => {
  it("keeps apart what is missing, null, empty and an empty list", async () => {
    await same([
      { id: "a", name: null, values: { [text]: "", [many]: [] }, links: {} },
      { id: "b", name: "", values: {}, links: {} },
      { id: "c", name: "null", values: { [text]: null }, links: {} },
      { id: "d", name: "d", values: { [text]: "x", [number]: 0 }, links: {} },
      { id: "e", name: "e", values: { [number]: false }, links: {} },
    ]);
    await same([{ values: {} }, { values: {} }]);
    await same([{ id: "a" }, { id: "b" }]);
    await same([]);
    await same([{ id: "a", values: { [many]: ["x"] } }]);
  });

  it("carries links, files, lookups, formulas and what only some entries have", async () => {
    await same(
      [
        {
          id: "a",
          values: { [many]: ["1", "2"], [link]: [id(7)], [file]: [id(8)] },
          links: {
            [link]: { targets: [{ id: id(7), name: null }], hidden: 0 },
          },
          files: {
            [file]: {
              files: [{ id: id(8), name: "a,b.pdf", size: 1 }],
              hidden: 1,
              unavailable: 0,
            },
          },
          lookups: {},
          formulas: {},
          withoutAccount: { app: null },
          description: "# Title\n\n- a",
        },
        {
          id: "b",
          values: {},
          links: {},
          files: {},
          lookups: { [text]: { hidden: 1, more: 2 } },
          formulas: {
            [formula]: {
              status: "error",
              code: "division_by_zero",
              message: "Geteilt durch 0.",
            },
            [number]: { status: "unavailable" },
          },
          description: "",
        },
      ],
      { pendingEntries: 3 },
    );
  });

  it("is not broken by the content of values and keys", async () => {
    const hostile = [
      "a,b|c\td",
      "line\nbreak\r\n  data[2]{x}:",
      'quote " and \\',
      "null",
      "true",
      "12",
      "-0",
      "1e3",
      " padded ",
      "",
      "- item",
      "# comment",
      "{}",
      "[]",
      "\u0000\u0001\u2028",
      "Größe 日本 🎉",
    ];
    await same(
      hostile.map((value, i) => ({
        id: String(i),
        name: value,
        values: { [text]: value, [many]: [value], ['k,"{}:\n']: value },
      })),
    );
  });

  it("is at least a quarter smaller than JSON for 100 entries with nine fields", async () => {
    const fields = Array.from({ length: 9 }, (_, i) => id(100 + i));
    const data = Array.from({ length: 100 }, (_, i) => ({
      id: id(1000 + i),
      name: `Customer ${i}`,
      values: Object.fromEntries(
        fields.map((field, f) => [
          field,
          [
            `Customer ${i}`,
            i * 125.5,
            "2026-03-14",
            id(200 + (i % 4)),
            i % 2 === 0,
            id(300 + (i % 5)),
            `contact${i}@example.com`,
            [id(400), id(401 + (i % 3))],
            `Follow up in week ${i % 52}`,
          ][f],
        ]),
      ),
      links: {},
      files: {},
      lookups: {},
      formulas: {},
      version: 1,
    }));
    const { json, toon } = await answers({ data, nextCursor: null });
    expect(expandEntries(decode(toon))).toStrictEqual(JSON.parse(json));
    const [jsonBytes, toonBytes] = [json, toon].map((s) =>
      Buffer.byteLength(s),
    );
    expect(toonBytes).toBeLessThanOrEqual(jsonBytes! * 0.75);
  });
});
