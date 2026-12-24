import { beforeEach, expect, it, vi } from "vitest";
import type { BaseEntry } from "./entry";
import type { BaseEntryFormula } from "./formula-results";

const FORMULA = "formel";
const REF = { baseId: "base", tableId: "tabelle" };
const ACTOR = { accountId: "konto" };
const entry = (n: number, formula?: BaseEntryFormula): BaseEntry => ({
  ...{ id: `eintrag-${n}`, tableId: REF.tableId, name: null, version: 1 },
  values: formula ? {} : { [FORMULA]: n },
  formulas: formula ? { [FORMULA]: formula } : {},
});

let clock = 0;
let page: BaseEntry[] = [];
/** What an entry by itself is, and how long it takes. */
const alone = vi.fn<(...args: unknown[]) => Promise<BaseEntry | null>>();
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: unknown, fn: (client: unknown) => unknown) =>
    fn({ query: async () => ({ rows: [] }) }),
}));
vi.mock("./entries", () => ({ getBaseEntry: alone }));
vi.mock("./entry", () => ({
  selectEntryFiles: async () => [],
  shownFile: (file: unknown) => file,
}));
vi.mock("./entry-query", () => ({
  listBaseEntries: async () => ({ status: "ok", items: page, next: null }),
}));

const { listBaseEntriesForExport } = await import("./export");
const read = async (budget: { ms: number }) =>
  (await listBaseEntriesForExport(ACTOR, REF, {
    ...{ limit: 10, after: null, budget },
    reading: {} as never,
  }))!.items;

beforeEach(() => {
  clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  alone.mockReset();
});

it("calculates by itself what a page had no time for, and only that", async () => {
  page = [
    entry(1),
    entry(2, { status: "not_calculated" }),
    entry(3, { status: "error", code: "limit", message: "" }),
    entry(4, {
      status: "error",
      code: "division_by_zero",
      message: "",
    } as never),
    entry(5, { status: "unavailable" }),
  ];
  alone.mockImplementation(async (...args) =>
    entry(Number(String(args[3]).at(-1))),
  );
  const items = await read({ ms: 1000 });
  expect(alone.mock.calls.map((args) => args[3])).toEqual([
    "eintrag-2",
    "eintrag-3",
  ]);
  expect(items.map(({ values }) => values[FORMULA])).toEqual([
    ...[1, 2, 3, undefined, undefined],
  ]);
  expect(items.flatMap(({ notCalculated }) => notCalculated)).toEqual([]);
});

it("ends when the time of the table is over, and names what is missing", async () => {
  page = [1, 2, 3, 4].map((n) => entry(n, { status: "not_calculated" }));
  alone.mockImplementation(async (...args) => {
    clock += 600;
    return entry(Number(String(args[3]).at(-1)));
  });
  const budget = { ms: 1000 };
  const items = await read(budget);
  expect(alone).toHaveBeenCalledTimes(2);
  expect(items.map(({ notCalculated }) => notCalculated)).toEqual([
    [],
    [],
    [FORMULA],
    [FORMULA],
  ]);
  // Nothing is left for the pages after it either.
  await read(budget);
  expect(alone).toHaveBeenCalledTimes(2);
});
