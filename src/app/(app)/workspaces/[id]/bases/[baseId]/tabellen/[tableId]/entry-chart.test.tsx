// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BaseChart } from "@/lib/bases";
import { resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";
import { selectOf } from "@/app/_ui/select-test";

const follow = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock("../../../entry-actions", () => ({ createEntryAction: vi.fn() }));
vi.mock("next/navigation", () => import("./test-address"));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: ({ refresh }: { refresh: () => void }) => {
    follow.refresh = refresh;
    return { refreshed() {}, stop() {} };
  },
}));
configure({ asyncUtilTimeout: 10_000 });

beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  vi.stubGlobal("fetch", answerFetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const kind = fieldOf("single_select", { name: "Art" });
const price = fieldOf("number", { name: "Preis" });
/** Every second of the wines is of the kind b, the others of a. */
const wines = (count: number) =>
  Array.from({ length: count }, (_, n) =>
    entryOf(`w${n + 1}`, {
      name: `Wein ${n + 1}`,
      single_select: n % 2 ? "b" : "a",
      number: n + 1,
    }),
  );
const chartOf = (count: number): BaseChart => {
  const [b, a] = [Math.floor(count / 2), Math.ceil(count / 2)];
  return {
    count,
    amount: count,
    groups: [
      { value: "a", count: a, amount: a },
      { value: "b", count: b, amount: b },
    ],
    secondGroups: [],
    hidden: {},
  };
};
const start = (
  count: number,
  more: Partial<BaseChart> = {},
  options: NonNullable<Parameters<typeof table>[2]>["options"] = {},
) => {
  held.chart = { ...chartOf(count), ...more };
  held.within = (entry, key) =>
    JSON.stringify(entry.values.single_select) === key;
  return render(
    table([kind, price], wines(count), { presentation: "chart", options }),
  );
};
const mark = (name: RegExp) => screen.getByRole("button", { name });
const entries = () =>
  within(screen.getByRole("list", { name: "Einträge", hidden: true }));

describe("the chart of a table", () => {
  it("asks for its numbers alone, again after a change", async () => {
    start(4);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "Anzahl je Art",
    );
    expect(mark(/^A: 2, Einträge zeigen/)).toBeTruthy();
    expect(screen.queryByText("Wein 1")).toBeNull();
    expect(held.asked).toEqual([]);
    held.chart = chartOf(6);
    act(() => follow.refresh());
    await waitFor(() => expect(mark(/^A: 3,/)).toBeTruthy());
    expect(held.asked).toHaveLength(1);
    expect(held.asked[0]).toContain("zahlen=1");
    expect(held.asked[0]).not.toContain("fenster=");
  });

  it("shows the entries behind a part, page by page, and is there again after one of them", async () => {
    start(130);
    fireEvent.click(mark(/^B: 65,/));
    const dialog = screen.getByRole("dialog", { name: "B" });
    expect(dialog.textContent).toContain("65 Einträge");
    await waitFor(() =>
      expect(entries().getAllByRole("listitem")).toHaveLength(50),
    );
    expect(held.asked[0]).toContain(
      `fenster=0%3A50&teil=${encodeURIComponent('"b"')}`,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Weitere Einträge zeigen" }),
    );
    await waitFor(() =>
      expect(entries().getAllByRole("listitem")).toHaveLength(65),
    );
    expect(
      screen.queryByRole("button", { name: "Weitere Einträge zeigen" }),
    ).toBeNull();

    fireEvent.click(entries().getByRole("button", { name: /^Wein 130/ }));
    expect(
      await screen.findByRole("dialog", { name: "Wein 130" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "B" })).toBeNull();
    // Goes on within the part.
    fireEvent.click(screen.getByRole("button", { name: "Vorheriger Eintrag" }));
    expect(
      await screen.findByRole("dialog", { name: "Wein 128" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    await screen.findByRole("dialog", { name: "B" });
    expect(entries().getAllByRole("listitem")).toHaveLength(65);
    expect(document.activeElement?.textContent).toContain("Wein 130");
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(mark(/^B: 65,/));
  });

  it("keeps the number of an open part up to date with the chart", async () => {
    start(4);
    fireEvent.click(mark(/^B: 2,/));
    held.entries = wines(6);
    held.chart = chartOf(6);
    act(() => follow.refresh());
    const dialog = screen.getByRole("dialog", { name: "B" });
    await waitFor(() => expect(dialog.textContent).toContain("3 Einträge"));
    expect(entries().getAllByRole("listitem")).toHaveLength(3);
  });

  it("lets the second group of a part be chosen, where a color is too narrow", async () => {
    const split = [
      { count: 1, amount: 1 },
      { count: 0, amount: 0 },
      { count: 1, amount: 1 },
    ];
    start(
      4,
      {
        groups: chartOf(4).groups.map((group) => ({ ...group, split })),
        secondGroups: [1, 2, 3].map((value) => ({
          value,
          count: 1,
          amount: 1,
        })),
      },
      {
        chart: {
          kind: "column",
          value: { summary: "count" },
          secondGroup: { fieldId: "number" },
        },
      },
    );
    fireEvent.click(mark(/^A, 3: 1,/));
    expect(screen.getByRole("dialog", { name: "A, 3" })).toBeTruthy();
    const choice = selectOf(
      screen.getByRole("combobox", {
        name: "Preis",
      }),
    );
    expect([...choice.options].map(({ text }) => text)).toEqual([
      "Alle",
      "1 (1)",
      "3 (1)",
    ]);
    fireEvent.change(choice, { target: { value: "all" } });
    expect(screen.getByRole("dialog", { name: "A" })).toBeTruthy();
    await waitFor(() => expect(held.asked.at(-1)).toContain("teil="));
    expect(held.asked.at(-1)).not.toContain("zweiter-teil=");
  });

  it("says what it lacks", () => {
    start(
      4,
      { hidden: { value: 1, group: 2 } },
      {
        chart: { kind: "bar", value: { summary: "sum", fieldId: "number" } },
      },
    );
    expect(document.body.textContent).toContain(
      "Verknüpfungen, die du nicht sehen darfst, fehlen in diesen Werten.",
    );
    expect(document.body.textContent).toContain(
      "Verknüpfungen, die du nicht sehen darfst, haben hier keine Gruppe.",
    );
  });

  it("offers a first entry in place of a chart of none", () => {
    start(0, { groups: [] });
    expect(screen.getByText("Noch keine Einträge")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Anzahl/ })).toBeNull();
  });
});
