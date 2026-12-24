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
import type { DisplayOptions } from "@/app/_ui/display-options";
import { dropUnsent } from "@/app/_ui/use-save";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";

const server = vi.hoisted(() => ({ save: vi.fn(), create: vi.fn() }));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: server.save,
  createEntryAction: server.create,
}));
vi.mock("next/navigation", () => import("./test-address"));
const stream = vi.hoisted(() => ({ changed: () => {} }));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: ({ refresh }: { refresh: () => void }) => {
    stream.changed = refresh;
    return { refreshed() {}, stop() {} };
  },
}));

// Only stops a wait that hangs: on a busy machine the default of 1 second stops working ones.
configure({ asyncUtilTimeout: 10_000 });

// happy-dom has no popover API and lays nothing out: a line is 44 pixels high here, ten are in sight.
const LINE = 44;
const layout = { lines: 0, scrolled: 0 };
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  layout.scrolled = 0;
  vi.stubGlobal("fetch", answerFetch);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const isLines = this.matches("tbody:has([data-line]), ul");
      const isFrame = this.matches("div:has(> table), div:has(> ul)");
      const [top, height] = isLines
        ? [-layout.scrolled * LINE, layout.lines * LINE]
        : [0, isFrame ? 10 * LINE : 0];
      return {
        top,
        height,
        bottom: top + height,
        left: 0,
        right: 0,
      } as DOMRect;
    },
  );
});
afterEach(() => {
  cleanup();
  dropUnsent();
  server.save.mockReset();
  server.create.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const number = fieldOf("number");
const many = (count: number) =>
  Array.from({ length: count }, (_, n) => entryOf(`e${n}`, { number: n }));
const cell = (id: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-cell]")].find(
    (one) => one.dataset.cell === id,
  );
const lines = () =>
  [...document.querySelectorAll<HTMLElement>("[data-line]")].map((row) =>
    Number(row.dataset.line),
  );
async function scrollTo(line: number) {
  layout.scrolled = line;
  await act(async () => {
    window.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}
const press = (key: string, more: object = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...more });

describe("a table of 100,000 entries", () => {
  const open = async (more?: Parameters<typeof table>[2]) => {
    layout.lines = 100_000;
    const view = render(table([number], many(100_000), more));
    await scrollTo(0);
    return view;
  };

  it("holds the lines in sight, tells how many there are and leads to any place", async () => {
    await open();
    expect(lines().length).toBeLessThan(40);
    const all = screen.getByRole("table", { name: "Einträge" });
    // With the headings and the last line.
    expect(all.getAttribute("aria-rowcount")).toBe("100002");
    expect(cell("e0:name")!.closest("tr")!.getAttribute("aria-rowindex")).toBe(
      "2",
    );
    expect(held.asked).toEqual([]);

    await scrollTo(70_000);
    expect(lines()).toContain(70_005);
    expect(screen.getAllByText("Eintrag wird geladen").length).toBeGreaterThan(
      10,
    );
    await waitFor(() => expect(cell("e70005:number")).toBeTruthy());
    expect(held.asked).toHaveLength(1);
    expect(cell("e0:name")).toBeUndefined();
    // The room of all others is there.
    const rooms = [...all.querySelectorAll<HTMLElement>("tr[role=none]")].map(
      (row) => Number(/calc\((\d+) /.exec(row.getAttribute("style")!)![1]),
    );
    expect(rooms.reduce((sum, one) => sum + one, 0) + lines().length).toBe(
      100_000,
    );
  });

  it("is gone through with the keys, to both ends at once", async () => {
    await open();
    expect(document.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(
      1,
    );
    act(() => cell("e0:name")!.focus());
    press("ArrowDown");
    press("ArrowRight");
    expect(document.activeElement).toBe(cell("e1:number"));
    press("Home");
    expect(document.activeElement).toBe(cell("e1:name"));
    press("End", { ctrlKey: true });
    // It is there to hold the focus before its entry is.
    expect(document.activeElement!.closest("tr")!.dataset.line).toBe("99999");
    expect(document.activeElement!.textContent).toBe("");
    await scrollTo(99_990);
    await waitFor(() =>
      expect(document.activeElement).toBe(cell("e99999:number")),
    );
    press("ArrowUp");
    expect(document.activeElement).toBe(cell("e99998:number"));
    press("Home", { ctrlKey: true });
    expect(document.activeElement!.closest("tr")!.dataset.line).toBe("0");
  });

  it("keeps the line with the focus and an open input when they scroll away", async () => {
    await open();
    act(() => cell("e3:number")!.focus());
    await scrollTo(50_000);
    expect(document.activeElement).toBe(cell("e3:number"));
    expect(lines()).toContain(50_005);
    // From there on, and not from what is in sight.
    press("ArrowDown");
    expect(document.activeElement).toBe(cell("e4:number"));

    fireEvent.click(cell("e4:number")!);
    const input = document.activeElement as HTMLInputElement;
    fireEvent.change(input, { target: { value: "77" } });
    await scrollTo(80_000);
    await act(async () => stream.changed());
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("77");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(cell("e4:number"));
  });

  it("brings only what is in sight up to date, without an empty line", async () => {
    await open();
    await scrollTo(50_000);
    await waitFor(() => expect(cell("e50005:number")).toBeTruthy());
    held.asked = [];
    held.entries = held.entries.map((entry) =>
      entry.id === "e50005" ? entryOf("e50005", { number: -1 }) : entry,
    );
    act(() => stream.changed());
    expect(cell("e50005:number")!.textContent).toBe("50.005");
    expect(screen.queryByText("Eintrag wird geladen")).toBeNull();
    await waitFor(() => expect(cell("e50005:number")!.textContent).toBe("-1"));
    expect(held.asked).toHaveLength(1);
    const asked = new URLSearchParams(held.asked[0]!.split("?")[1]);
    expect(asked.has("stand")).toBe(true);
    expect(asked.getAll("fenster").length).toBeLessThan(3);
    expect(asked.getAll("fenster")).not.toContain("0:50");
  });
});

describe("a list", () => {
  it("has a name and what the chosen fields hold, and opens an entry", async () => {
    layout.lines = 2;
    const price = fieldOf("number", { id: "price", name: "Preis" });
    const place = fieldOf("text", { id: "place", name: "Ort" });
    render(
      table(
        [price, place],
        [
          entryOf("e", { price: 12, place: "Keller" }),
          entryOf("f", { place: "Halle" }),
        ],
        {
          presentation: "list",
          options: { fields: ["place"], summaries: { price: "sum" } },
        },
      ),
    );
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "Einträge" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("aria-posinset"))).toEqual([
      "1",
      "2",
    ]);
    expect(cell("e:name")!.textContent).toBe("Titel eKeller");
    act(() => cell("e:name")!.focus());
    press("ArrowDown");
    expect(document.activeElement).toBe(cell("f:name"));
    fireEvent.click(cell("f:name")!);
    const sheet = screen.getByRole("dialog", { name: "Titel f" });
    // All fields, also those the view leaves out.
    expect(within(sheet).getByText("Preis")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Preis: Summe/ })).toBeTruthy();
  });
});

describe("groups", () => {
  const kind = fieldOf("single_select", { id: "kind", name: "Art" });
  const options: Partial<BaseViewOptions> = {
    group: { fieldId: "kind" },
    summaries: { number: "sum" },
  };
  const open = async (more: Parameters<typeof table>[2] = {}) => {
    held.groups = [
      { value: "a", count: 0 },
      { value: "b", count: 0 },
      { value: null, count: 0 },
    ];
    // An entry with several values stands in the group of each.
    held.within = (entry, value) =>
      value === null
        ? !entry.values.kind
        : [entry.values.kind].flat().includes(value as string);
    held.summary = {
      all: { number: { filled: 4, sum: 10 } },
      groups: [
        { value: "a", summary: { number: { filled: 2, sum: 3 } } },
        { value: "b", summary: { number: { filled: 1, sum: 2, hidden: 1 } } },
      ],
    };
    layout.lines = 7;
    const view = render(
      table(
        [number, kind],
        [
          entryOf("e", { number: 1, kind: "a" }),
          entryOf("f", { number: 2, kind: ["a", "b"] }),
          entryOf("g", { number: 5 }),
        ],
        { options, ...more },
      ),
    );
    await screen.findByText("Summe 3");
    return view;
  };
  const heading = (name: RegExp) => screen.getByRole("button", { name });

  it("have a heading with their value, number and sum, and can be closed", async () => {
    await open();
    expect(heading(/^A\s?2$/).getAttribute("aria-expanded")).toBe("true");
    expect(heading(/^Ohne Wert\s?1$/)).toBeTruthy();
    expect(cell('f:name "a"')).toBeTruthy();
    expect(cell('f:name "b"')).toBeTruthy();
    act(() => cell('f:name "b"')!.focus());
    expect(document.activeElement).toBe(cell('f:name "b"'));
    press("ArrowUp");
    expect(document.activeElement).toBe(heading(/^B\s?1$/));
    press("ArrowUp");
    expect(document.activeElement).toBe(cell('f:name "a"'));
    fireEvent.click(heading(/^A\s?2$/));
    expect(heading(/^A\s?2$/).getAttribute("aria-expanded")).toBe("false");
    expect(cell('f:name "a"')).toBeUndefined();
    expect(cell('f:name "b"')).toBeTruthy();
  });

  it("offer a new entry with their value, but none where it cannot be", async () => {
    await open();
    fireEvent.click(
      screen.getByRole("button", { name: "Eintrag in „A“ anlegen" }),
    );
    const sheet = screen.getByRole("dialog", { name: "Neuer Eintrag" });
    expect(sheet.textContent).toContain("Aus der Ansicht übernommen: Art: A");
    const name = within(sheet).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Neu" } });
    const entry = entryOf("n", { name: "Neu", kind: "a" });
    server.create.mockResolvedValueOnce({ status: "created", entry });
    held.entries = [...held.entries, entry];
    fireEvent.submit(sheet.querySelector("form")!);
    await waitFor(() =>
      expect(document.activeElement).toBe(cell('n:name "a"')),
    );
    const sent = server.create.mock.lastCall![1] as FormData;
    expect(JSON.parse(String(sent.get("values")))).toEqual({
      name: ["Neu"],
      kind: ["a"],
    });
    cleanup();
    await open({ canEdit: false });
    expect(screen.queryByRole("button", { name: /anlegen$/ })).toBeNull();
  });
});

describe("the last line", () => {
  it("tells the number and what was chosen, and that something is hidden", async () => {
    layout.lines = 1;
    held.summary = {
      all: { number: { filled: 2, average: 15.336, hidden: 3 } },
      groups: [],
    };
    const onChange = vi.fn<(next: DisplayOptions) => void>();
    const date = fieldOf("date");
    render(
      table([number, date], [entryOf("e", { number: 5 })], {
        canEdit: false,
        options: { summaries: { number: "average" } },
        onChange,
      }),
    );
    // The entries do not wait for it.
    expect(cell("e:number")!.textContent).toBe("5");
    expect(screen.getByText("Ø …")).toBeTruthy();
    expect(await screen.findByText("Ø 15,34")).toBeTruthy();
    const line = screen.getByRole("row", { name: /^1 Eintrag/ });
    expect(line.textContent).toContain("ohne Verborgenes");
    const menu = screen.getByRole("menu", {
      name: "Zusammenfassung von F-date",
      hidden: true,
    });
    expect(
      within(menu)
        .getAllByRole("menuitemradio", { hidden: true })
        .map((item) => item.textContent),
    ).toEqual(["Keine", "Anzahl mit Wert", "Kleinster Wert", "Größter Wert"]);
    fireEvent.click(within(menu).getByText("Größter Wert"));
    expect(onChange.mock.lastCall![0].summaries).toEqual({
      number: "average",
      date: "max",
    });
  });
});

describe("without entries", () => {
  it("leads out of a filter that nothing fits", () => {
    const onChange = vi.fn<(next: DisplayOptions) => void>();
    const filter: BaseViewOptions["filter"] = {
      match: "all",
      conditions: [{ fieldId: "number", comparison: "gt", values: [5] }],
    };
    render(table([number], [], { options: { filter }, onChange }));
    expect(screen.getByText("Kein Eintrag passt zum Filter")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Filter entfernen" }));
    expect(onChange.mock.lastCall![0].conditions!.conditions).toEqual([]);
  });

  it("says when they could not be loaded", async () => {
    layout.lines = 1;
    render(table([number], [entryOf("e", { number: 5 })]));
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    await act(async () => stream.changed());
    expect(screen.getByRole("alert").textContent).toContain(
      "Nicht alle Einträge wurden geladen",
    );
    expect(cell("e:number")!.textContent).toBe("5");
    vi.stubGlobal("fetch", answerFetch);
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
