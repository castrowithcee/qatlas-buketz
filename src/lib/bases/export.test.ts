import { beforeEach, expect, it, vi } from "vitest";
import type { BaseEntry } from "./entry";
import { TOO_LONG, type BaseEntryFormula } from "./formula-results";

const FORMULA = "formel";
const ACTOR = { accountId: "konto" };
const NOT_YET: BaseEntryFormula = { status: "not_calculated" };
const entry = (n: number, formula?: BaseEntryFormula): BaseEntry => ({
  ...{ id: `eintrag-${n}`, tableId: "tabelle", name: null, version: 1 },
  values: formula ? {} : { [FORMULA]: n },
  formulas: formula ? { [FORMULA]: formula } : {},
});
const numberOf = ({ id }: Pick<BaseEntry, "id">) => Number(id.split("-")[1]);

let clock = 0;
let page: number[] = [];
/** What a call makes of its entries, and how long it takes. */
let calculate: (numbers: number[]) => BaseEntry[];
const asked: number[][] = [];
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: unknown, fn: (client: unknown) => unknown) =>
    fn({
      query: async () => ({
        rows: page.map((n) => ({
          ...{ id: `eintrag-${n}`, position: String(n) },
          ...{ createdAt: 0, updatedAt: 0, createdBy: null, updatedBy: null },
        })),
      }),
    }),
}));
vi.mock("./fields", () => ({ seesTable: async () => true }));
vi.mock("./entry", async (original) => ({
  ...(await original<object>()),
  loadShape: async () => ({ fields: [{ id: FORMULA }] }),
  withoutPending: async (_c: unknown, _s: unknown, rows: unknown) => rows,
  toEntry: (row: BaseEntry) => row,
  addLinked: async (...args: unknown[]) => args[3],
  selectEntryFiles: async () => [],
}));
vi.mock("./entry-descriptions", () => ({
  addDescriptions: async (_client: unknown, entries: unknown) => entries,
}));
vi.mock("./formula-results", async (original) => ({
  ...(await original<object>()),
  addFormulas: async (...args: unknown[]) => {
    const numbers = (args[3] as BaseEntry[]).map(numberOf);
    asked.push(numbers);
    return calculate(numbers);
  },
}));

const { isCutShort, listBaseEntriesForExport } = await import("./export");
const read = async (budget: { ms: number }) =>
  (await listBaseEntriesForExport(ACTOR, "base", "tabelle", {
    ...{ limit: 10, after: null, budget },
    reading: {} as never,
  }))!.items;

beforeEach(() => {
  clock = 0;
  asked.length = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});

it("asks again for what a call had no time for, and only for that", async () => {
  page = [1, 2, 3, 4, 5];
  const others: Record<number, BaseEntryFormula> = {
    1: { status: "error", code: "division_by_zero", message: "" } as never,
    // Too large by itself: more time does not help.
    2: { status: "error", code: "limit", message: "Zu lang" },
    3: { status: "unavailable" },
  };
  calculate = (numbers) =>
    numbers.map((n) =>
      others[n]
        ? entry(n, others[n])
        : asked.length > 1
          ? entry(n)
          : entry(n, n === 4 ? NOT_YET : { status: "error", ...TOO_LONG }),
    );
  const items = await read({ ms: 1000 });
  expect(asked).toEqual([page, [4, 5]]);
  expect(items.map(({ values }) => values[FORMULA])).toEqual([
    ...[undefined, undefined, undefined, 4, 5],
  ]);
  expect(items.some(isCutShort)).toBe(false);
});

it("gives each entry a call of its own once a call for many gets no further", async () => {
  page = [1, 2, 3];
  calculate = (numbers) =>
    numbers.map((n) => (numbers.length > 1 ? entry(n, NOT_YET) : entry(n)));
  const items = await read({ ms: 1000 });
  expect(asked).toEqual([page, page, [1], [2], [3]]);
  expect(items.map(({ values }) => values[FORMULA])).toEqual([1, 2, 3]);
});

it("ends when the time of the table is over, and tells what is missing", async () => {
  page = [1, 2, 3, 4];
  // One more entry with each call.
  calculate = (numbers) => {
    if (asked.length > 1) clock += 600;
    return numbers.map((n, i) => (i === 0 ? entry(n) : entry(n, NOT_YET)));
  };
  const budget = { ms: 1000 };
  const items = await read(budget);
  expect(asked).toHaveLength(3);
  expect(items.map(isCutShort)).toEqual([false, false, false, true]);
  // Nothing is left for the pages after it either.
  await read(budget);
  expect(asked).toHaveLength(4);
});
