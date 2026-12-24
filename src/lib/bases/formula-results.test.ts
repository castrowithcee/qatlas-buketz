import type { PoolClient } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import type { BaseEntry, EntryShape } from "./entry";
import { addFormulas } from "./formula-results";
import type { FormulaSources } from "./formula-values";

afterEach(() => vi.restoreAllMocks());

it("calculates the first entries of an answer when the time is not enough for all", async () => {
  const formula = {
    id: "f",
    tableId: "t",
    name: "Formel",
    type: "formula",
    kept: true,
    result: { kind: "number", format: { kind: "plain" } },
    formula: { source: "1 + 1", stored: true, uses: [], bases: ["b"] },
  };
  const shown = ["c", "a", "e", "b", "d"];
  const query = async (text: string) => {
    if (!text.includes("base_formula_sources")) {
      return { rows: shown.toSorted().map((id) => ({ id, waits: true })) };
    }
    const sources = {
      tableId: "t",
      timeZone: "Europe/Berlin",
      fields: [
        { ...formula, formula: { ...formula.formula, result: formula.result } },
      ],
      options: {},
      accounts: {},
      entries: shown.toSorted().map((id) => ({ id, values: {} })),
    } as unknown as FormulaSources;
    return { rows: [{ sources }] };
  };
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 200));
  const entries = await addFormulas(
    { query } as unknown as PoolClient,
    "t",
    { fields: [formula] } as unknown as EntryShape,
    shown.map((id) => ({ id, values: {} }) as unknown as BaseEntry),
  );
  expect(entries.map(({ id }) => id)).toEqual(shown);
  const calculated = entries.filter(({ values }) => values.f === 2);
  expect(calculated.length).toBeGreaterThan(0);
  expect(calculated.length).toBeLessThan(shown.length);
  expect(calculated).toEqual(entries.slice(0, calculated.length));
  expect(entries.at(-1)!.formulas).toEqual({ f: { status: "not_calculated" } });
});
