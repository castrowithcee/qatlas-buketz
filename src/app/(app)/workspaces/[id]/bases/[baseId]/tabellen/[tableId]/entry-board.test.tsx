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
import { DisplayContext, useDisplay } from "@/app/_ui/display-context";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import type { EntryMove, EntryMoved } from "../../../entry-actions";
import type { EntryTarget } from "../../../entry-target";
import { resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";

const server = vi.hoisted(() => ({
  create: vi.fn(),
  move: vi.fn(),
  /** Tells the page that somebody has changed something. */
  tell: () => {},
}));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: vi.fn(),
  createEntryAction: server.create,
  moveEntryAction: server.move,
}));
vi.mock("next/navigation", () => import("./test-address"));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: ({ refresh }: { refresh: () => void }) => {
    server.tell = refresh;
    return { refreshed() {}, stop() {} };
  },
}));
configure({ asyncUtilTimeout: 10_000 });

// happy-dom lays nothing out: here a card is 100 pixels high, a column shows five of them, and the columns
// stand 300 pixels from each other in a window that has room for all.
const CARD = 100;
const WIDE = 300;
const scrolled = new Map<string, number>();
const box = (left: number, top: number, height: number) =>
  ({
    left,
    top,
    height,
    width: WIDE - 20,
    right: left + WIDE - 20,
    bottom: top + height,
  }) as DOMRect;
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  scrolled.clear();
  server.move.mockImplementation(moved);
  vi.stubGlobal("fetch", answerFetch);
  vi.stubGlobal("innerWidth", 3_000);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const column = this.closest("section[id^=spalte-]");
      if (!column) return { ...box(0, 0, 600), right: 3_000 };
      const left = WIDE * [...column.parentElement!.children].indexOf(column);
      const list = column.querySelector<HTMLElement>("[data-lane]")!;
      const top = -(scrolled.get(list.dataset.lane!) ?? 0) * CARD;
      if (this === list) {
        const card = list.querySelector("[data-card]");
        const count = Number(card?.getAttribute("aria-setsize") ?? 0);
        return box(left, top, count * CARD);
      }
      if (this.matches("[data-card]")) {
        return box(left, top + Number(this.dataset.line) * CARD, CARD);
      }
      return box(left, 0, this.matches("[data-drag-scroll]") ? 500 : 600);
    },
  );
});
afterEach(() => {
  act(() => offerUndo(null));
  cleanup();
  server.create.mockReset();
  server.move.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const kind = fieldOf("single_select", { id: "kind", name: "Art" });
const number = fieldOf("number");
const board = (
  entries: Parameters<typeof table>[1],
  {
    fields = [kind, number],
    options,
    ...more
  }: Parameters<typeof table>[2] & { fields?: (typeof kind)[] } = {},
) => (
  <>
    {table(fields, entries, {
      presentation: "board",
      options: { group: { fieldId: "kind" }, ...options },
      ...more,
    })}
    <UndoHost />
  </>
);
/** Entries by the option they have, e0 first. */
const of = (...kinds: (string | null)[]) =>
  kinds.map((kind, n) =>
    entryOf(`e${n}`, { number: n, ...(kind && { kind }) }),
  );
/** In place of the server: writes the value and puts the entry behind the other one. */
async function moved(
  { entryId }: EntryTarget,
  { version, values, after }: EntryMove,
): Promise<EntryMoved> {
  const at = held.entries.findIndex(({ id }) => id === entryId);
  const entry = held.entries[at]!;
  if (entry.version !== version) {
    return { status: "refused", message: "Inzwischen geändert." };
  }
  const { kind, ...rest } = entry.values;
  const [text = kind as string | undefined] = values.kind ?? [];
  const isEmptied = values.kind?.length === 0;
  const next = {
    ...entry,
    version: version + 1,
    values: { ...rest, ...(text && !isEmptied && { kind: text }) },
  };
  const behind = held.entries[at - 1]?.id ?? null;
  const others = held.entries.filter(({ id }) => id !== entryId);
  const place =
    after === undefined
      ? at
      : after === null
        ? 0
        : others.findIndex(({ id }) => id === after) + 1;
  held.entries = others.toSpliced(place, 0, next);
  return {
    status: "moved",
    entry: next,
    ...(after !== undefined && { behind }),
  };
}
/** The groups that the server tells of. */
function groupBy(...values: (string | null)[]) {
  held.groups = values.map((value) => ({ value, count: 0 }));
  held.within = ({ values }, value) => (values.kind ?? null) === value;
}
const column = (name: string) => screen.getByRole("region", { name });
/** The names on the cards of a column. */
const cards = (name: string) =>
  [...column(name).querySelectorAll<HTMLElement>("[data-card] a > span")].map(
    (one) => one.firstElementChild!.textContent,
  );
const card = (id: string) =>
  document.querySelector<HTMLElement>(`[data-drag-item="${id}"]`)!;
const actions = (id: string) =>
  screen.getByRole("button", { name: `Aktionen für Titel ${id}` });
/** What the menu of a card offers now. */
const items = (id: string) =>
  new Map(
    [...card(id).querySelectorAll<HTMLElement>("[role^=menuitem]")].map(
      (one) => [one.textContent, one],
    ),
  );
function choose(id: string, ...names: string[]) {
  fireEvent.click(actions(id));
  for (const name of names) fireEvent.click(items(id).get(name)!);
}
/** By the mouse, to a point of the window. */
function drag(id: string, x: number, y: number) {
  const pointer = { pointerId: 1, button: 0, pointerType: "mouse" };
  fireEvent.pointerDown(card(id).querySelector("a")!, {
    ...pointer,
    clientX: 5,
    clientY: 5,
  });
  const at = { ...pointer, clientX: x, clientY: y };
  fireEvent.pointerMove(window, at);
  fireEvent.pointerUp(window, at);
}

describe("a board", () => {
  it("has a column for each option with its entries and their number", () => {
    groupBy("a", "old", null);
    render(board(of("a", "old", null, "a")));
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["A 2", "B 0", "Alt (deaktiviert) 1", "Ohne Art 1"]);
    expect(cards("A 2")).toEqual(["Titel e0", "Titel e3"]);
    // Without the field of the columns.
    expect(card("e3").textContent).toContain("F-number: 3");
    expect(card("e3").textContent).not.toContain("Art");
    expect(card("e3").querySelector("img")).toBeNull();
  });

  it("opens an entry, and offers a reader nothing that changes one", () => {
    groupBy("a");
    render(board(of("a"), { canEdit: false }));
    expect(card("e0")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Eintrag in/ })).toBeNull();
    fireEvent.click(actions("e0"));
    expect(
      screen.queryByRole("menuitem", {
        name: /^(Verschieben|Nach)/,
        hidden: true,
      }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: /Titel e0/ }));
    expect(screen.getByRole("dialog", { name: "Titel e0" })).toBeTruthy();
  });

  it("says what it lacks, with the way there for who may change fields", () => {
    const { unmount } = render(
      board(of(null), { fields: [number], options: { group: null } }),
    );
    expect(screen.getByText("Für ein Kanban fehlt ein Feld")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    unmount();
    function Managed({ children }: { children: React.ReactNode }) {
      const display = useDisplay()!;
      const columnActions = { insert() {}, edit() {}, remove() {} };
      return (
        <DisplayContext value={{ ...display, columnActions }}>
          {children}
        </DisplayContext>
      );
    }
    const page = table([number], of(null), { presentation: "board" });
    render(
      <DisplayContext value={page.props.value}>
        <Managed>{page.props.children}</Managed>
      </DisplayContext>,
    );
    expect(
      screen.getByRole("link", { name: "Zu den Feldern" }).getAttribute("href"),
    ).toBe("/workspaces/w/bases/b/tabellen/t/felder");
  });
});

describe("a card", () => {
  it("is dragged to a place in another column, and back", async () => {
    groupBy("a", "b");
    render(board(of("a", "a", "b", "b")));
    drag("e0", WIDE + 50, 140);
    await waitFor(() => expect(cards("B 3")).toHaveLength(3));
    expect(cards("B 3")).toEqual(["Titel e2", "Titel e0", "Titel e3"]);
    expect(server.move).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: "w", baseId: "b", tableId: "t", entryId: "e0" },
      { version: 1, values: { kind: ["b"] }, after: "e2" },
    );
    expect(
      await screen.findByText("„Titel e0“ liegt jetzt in „B“."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() =>
      expect(server.move).toHaveBeenLastCalledWith(expect.anything(), {
        version: 2,
        values: { kind: ["a"] },
        after: null,
      }),
    );
  });

  it("is dragged within its column, and out of one that takes none", async () => {
    groupBy("a", "old", null);
    render(board(of("a", "a", "a", "old")));
    drag("e0", 50, 170);
    await waitFor(() =>
      expect(cards("A 3")).toEqual(["Titel e1", "Titel e0", "Titel e2"]),
    );
    expect(server.move.mock.calls[0]![1]).toEqual({
      version: 1,
      values: {},
      after: "e1",
    });
    server.move.mockClear();
    // The third column is the deactivated one, the fourth has no value.
    drag("e1", 2 * WIDE + 50, 10);
    drag("e3", 3 * WIDE + 50, 10);
    await waitFor(() => expect(cards("Ohne Art 1")).toEqual(["Titel e3"]));
    expect(server.move).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ entryId: "e3" }),
      { version: 1, values: { kind: [] }, after: undefined },
    );
  });

  it("only changes its column while the board is sorted", async () => {
    groupBy("a", "b");
    render(
      board(of("a", "a", "b"), {
        options: { sort: [{ fieldId: "number", descending: false }] },
      }),
    );
    drag("e0", 50, 170);
    drag("e0", WIDE + 50, 90);
    await waitFor(() => expect(server.move).toHaveBeenCalledOnce());
    expect(server.move.mock.calls[0]![1]).toEqual({
      version: 1,
      values: { kind: ["b"] },
      after: undefined,
    });
    await screen.findByRole("region", { name: "B 2" });
    expect(items("e1").has("Nach unten")).toBe(false);
    expect(items("e1").has("Verschieben nach …")).toBe(true);
  });

  it("goes the same ways through its menu, and the focus with it", async () => {
    groupBy("a", "b");
    render(board(of("a", "a", "a", "b")));
    act(() => actions("e2").focus());
    choose("e2", "Nach oben");
    await waitFor(() =>
      expect(cards("A 3")).toEqual(["Titel e0", "Titel e2", "Titel e1"]),
    );
    await waitFor(() => expect(document.activeElement).toBe(actions("e2")));
    choose("e2", "Nach oben");
    await waitFor(() => expect(cards("A 3")[0]).toBe("Titel e2"));
    expect(server.move.mock.calls[1]![1].after).toBeNull();
    choose("e2", "Verschieben nach …", "B");
    await waitFor(() => expect(cards("B 2")).toContain("Titel e2"));
    await waitFor(() => expect(document.activeElement).toBe(actions("e2")));
    // Its place in the order of the table stays.
    expect(server.move.mock.calls[2]![1]).toEqual({
      version: 3,
      values: { kind: ["b"] },
      after: undefined,
    });
  });

  it.each([
    ["from the start", "board"],
    ["in place of a table", "table"],
  ] as const)("stands in one column alone, %s", async (_, presentation) => {
    groupBy("a", "b");
    const before = of("a", "a", "b");
    const { rerender } = render(board(before, { presentation }));
    rerender(board(before));
    // An answer has the first column from before the move and the second one from after it.
    const between = async (address: string) => {
      const { windows, ...rest } = await (await answerFetch(address)).json();
      const [, second] = windows;
      return Response.json({ ...rest, windows: [before.slice(0, 2), second] });
    };
    const most = { now: 0 };
    const count = () =>
      document.querySelectorAll('[data-drag-item="e0"]').length;
    const watch = new MutationObserver(() => {
      most.now = Math.max(most.now, count());
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const text = "„Titel e0“ liegt jetzt in „B“.";

    // It comes in front of what the move itself answers.
    const answered = Promise.withResolvers<void>();
    server.move.mockImplementationOnce(async (...asked) => {
      const answer = await moved(...(asked as Parameters<typeof moved>));
      await answered.promise;
      return answer;
    });
    vi.stubGlobal("fetch", between);
    choose("e0", "Verschieben nach …", "B");
    await waitFor(() => expect(server.move).toHaveBeenCalledOnce());
    await act(async () => server.tell());
    await waitFor(() => expect(cards("B 2")).toContain("Titel e0"));
    expect(count()).toBe(1);

    // And another one while the board is brought up to date.
    const loaded = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", async (address: string) => {
      await loaded.promise;
      return answerFetch(address);
    });
    await act(async () => answered.resolve());
    expect(screen.queryByText(text)).toBeNull();
    expect(count()).toBe(1);
    await act(async () => loaded.resolve());
    expect(await screen.findByText(text)).toBeTruthy();
    expect(cards("A 1")).toEqual(["Titel e1"]);
    expect(cards("B 2")).toEqual(["Titel e0", "Titel e2"]);

    // The way back is no other.
    const back = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", async (address: string) => {
      await back.promise;
      return answerFetch(address);
    });
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(server.move).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByText(/steht wieder/)).toBeNull();
    await act(async () => back.resolve());
    expect(await screen.findByText(/steht wieder/)).toBeTruthy();
    expect(cards("A 2")).toEqual(["Titel e0", "Titel e1"]);
    expect(most.now).toBe(1);
    watch.disconnect();
  });

  it("shows what somebody else did first, and says so", async () => {
    groupBy("a", "b");
    render(board(of("a", "a")));
    held.entries = [
      { ...held.entries[0]!, version: 2, values: { name: "Neu", kind: "b" } },
      held.entries[1]!,
    ];
    drag("e0", WIDE + 50, 10);
    expect(await screen.findByText("Inzwischen geändert.")).toBeTruthy();
    await waitFor(() => expect(cards("B 1")).toEqual(["Neu"]));
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });
});

it("adds an entry with the value of the column, also to an empty one", async () => {
  groupBy("a");
  render(board(of("a")));
  fireEvent.click(
    screen.getByRole("button", { name: "Eintrag in „B“ anlegen" }),
  );
  const sheet = screen.getByRole("dialog", { name: "Neuer Eintrag" });
  expect(sheet.textContent).toContain("Aus der Ansicht übernommen: Art: B");
  server.create.mockImplementation(async () => {
    const entry = entryOf("new", { kind: "b" });
    held.entries = [...held.entries, entry];
    groupBy("a", "b");
    return { status: "created", entry };
  });
  fireEvent.change(within(sheet).getByRole("textbox"), {
    target: { value: "Titel new" },
  });
  fireEvent.click(within(sheet).getByRole("button", { name: "Anlegen" }));
  await waitFor(() => expect(cards("B 1")).toEqual(["Titel new"]));
  await waitFor(() =>
    expect(document.activeElement).toBe(card("new").querySelector("a")),
  );
});

describe("a column of 5,000 entries", () => {
  const lines = () =>
    [...column("A 5000").querySelectorAll<HTMLElement>("[data-line]")].map(
      (one) => Number(one.dataset.line),
    );
  async function open() {
    groupBy("a", "b");
    render(
      board(
        Array.from({ length: 5_001 }, (_, n) =>
          entryOf(`e${n}`, { kind: n === 5_000 ? "b" : "a" }),
        ),
      ),
    );
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }

  it("holds the cards in sight alone, and loads them where it is scrolled to", async () => {
    await open();
    expect(lines().length).toBeLessThanOrEqual(20);
    expect(held.asked).toEqual([]);
    scrolled.set('"a"', 3_000);
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(lines()[0]).toBe(2_990);
    expect(lines().length).toBeLessThanOrEqual(30);
    await waitFor(() => expect(cards("A 5000")).toContain("Titel e3000"));
    expect(cards("B 1")).toEqual(["Titel e5000"]);
  });

  it("is gone through with the keys, and to the columns beside it", async () => {
    await open();
    act(() => card("e1").querySelector("a")!.focus());
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    const at = () =>
      document.activeElement!.closest<HTMLElement>("[data-line]")!.dataset.line;
    press("ArrowDown");
    expect(at()).toBe("2");
    press("End");
    expect(at()).toBe("4999");
    await waitFor(() =>
      expect(document.activeElement!.textContent).toContain("Titel e4999"),
    );
    press("ArrowRight");
    expect(document.activeElement!.textContent).toContain("Titel e5000");
    press("ArrowRight");
    press("ArrowLeft");
    press("Home");
    expect(at()).toBe("0");
  });
});
