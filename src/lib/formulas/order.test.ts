import { expect, it } from "vitest";
import { MAX_FORMULA_CHAIN } from "./limits";
import { orderCalculations } from "./order";

const order = (reads: Record<string, string[]>) =>
  orderCalculations(
    Object.entries(reads).map(([fieldId, read]) => ({ fieldId, reads: read })),
  );

it("puts every field after those it reads", () => {
  expect(order({ a: ["c", "b", "plain"], b: ["c"], c: [] })).toEqual({
    ok: true,
    order: ["c", "b", "a"],
  });
});

it("finds circles, also of one field and over the links of several tables", () => {
  expect(order({ a: ["a"] })).toMatchObject({ fieldIds: ["a"] });
  // The total of an order reads its lines through a lookup, and a line reads the total.
  expect(
    order({
      other: ["total"],
      total: ["link", "linesLookup"],
      linesLookup: ["linesLink", "lineAmount"],
      lineAmount: ["orderLink", "total"],
    }),
  ).toEqual({
    ok: false,
    problem: "cycle",
    fieldIds: ["total", "linesLookup", "lineAmount"],
  });
});

it("limits how many depend on each other in a row, however many there are", () => {
  const row = (length: number) =>
    order(
      Object.fromEntries(
        Array.from({ length }, (_, index) => [`f${index}`, [`f${index + 1}`]]),
      ),
    );
  expect(row(MAX_FORMULA_CHAIN).ok).toBe(true);
  const deep = row(20_000);
  expect(deep).toMatchObject({ ok: false, problem: "too_deep" });
  expect(!deep.ok && deep.fieldIds.length).toBe(MAX_FORMULA_CHAIN + 1);
});
