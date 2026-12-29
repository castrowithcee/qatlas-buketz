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
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import { dropUnsent } from "@/app/_ui/use-save";
import type { EntryWrite, EntryWriteResult } from "../../../entry-actions";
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

const server = vi.hoisted(() => ({ write: vi.fn(), findNamed: vi.fn() }));
vi.mock("../../../entry-actions", () => ({
  writeEntriesAction: server.write,
  findNamedAction: server.findNamed,
  saveEntryValueAction: vi.fn(),
  createEntryAction: vi.fn(),
}));
vi.mock("next/navigation", () => import("./test-address"));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: () => ({ refreshed() {}, stop() {} }),
}));

configure({ asyncUtilTimeout: 10_000 });

beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
  HTMLDialogElement.prototype.showModal ??= () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  vi.stubGlobal("fetch", answerFetch);
  // All of them are written, unless a test says something else.
  server.write.mockImplementation(async (_place, writes: EntryWrite[]) => ({
    status: "written",
    results: writes.map(({ version = 0 }): EntryWriteResult => ({
      version: version + 1,
      refused: [],
    })),
  }));
});
afterEach(() => {
  cleanup();
  dropUnsent();
  act(() => offerUndo(null));
  server.write.mockReset();
  server.findNamed.mockReset();
  vi.unstubAllGlobals();
});

const number = fieldOf("number");
const place = fieldOf("text", { id: "place", name: "Ort" });
const some = (count: number) =>
  Array.from({ length: count }, (_, n) =>
    entryOf(`e${n}`, { number: n, place: `Ort ${n}` }),
  );
const cell = (id: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-cell]")].find(
    (one) => one.dataset.cell === id,
  )!;
const open = (id: string) => act(() => cell(id).focus());
const press = (key: string, more: object = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...more });
const marked = () =>
  [
    ...document.querySelectorAll(
      "[data-at][aria-selected=true] [data-cell]:not(input)",
    ),
  ].map((one) => one.textContent);
/** Sends an event of the clipboard, as browsers do without an input: to the page. */
function clipboard(type: "copy" | "paste", text = "") {
  let copied: string | null = null;
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    clipboardData: {
      getData: () => text,
      setData: (_type: string, value: string) => (copied = value),
    },
  });
  act(() => void document.body.dispatchEvent(event));
  return copied;
}
const sent = () => server.write.mock.lastCall![1] as EntryWrite[];

describe("an area of cells", () => {
  it("is marked with Shift and the arrows and copied as it reads", () => {
    render(table([number, place], some(4)));
    open("e1:name");
    expect(clipboard("copy")).toBe("Titel e1");
    press("ArrowDown", { shiftKey: true });
    press("ArrowRight", { shiftKey: true });
    expect(document.activeElement).toBe(cell("e2:number"));
    expect(marked()).toEqual(["Titel e1", "1", "Titel e2", "2"]);
    expect(screen.getByText("Markiert: 2 × 2 Zellen")).toBeTruthy();
    expect(clipboard("copy")).toBe("Titel e1\t1\nTitel e2\t2\n");
    press("Escape");
    expect(marked()).toEqual([]);
    expect(document.activeElement).toBe(cell("e2:number"));
    press("End", { shiftKey: true, ctrlKey: true });
    expect(marked()).toEqual(["2", "Ort 2", "3", "Ort 3"]);
    press("ArrowUp");
    expect(marked()).toEqual([]);
  });

  it("is marked with the mouse, and then no click opens a value", () => {
    render(table([number, place], some(4)));
    const at = (id: string) => cell(id).closest("[data-at]")!;
    const mouse = { pointerType: "mouse", button: 0, buttons: 1 };
    fireEvent.pointerDown(cell("e0:number"), mouse);
    fireEvent.pointerOver(at("e2:place"), mouse);
    expect(marked()).toHaveLength(6);
    fireEvent.click(cell("e2:place"), { detail: 1 });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerDown(cell("e3:number"), { ...mouse, shiftKey: true });
    expect(marked()).toEqual(["0", "1", "2", "3"]);
    fireEvent.click(cell("e3:number"), { detail: 1, shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.pointerDown(cell("e3:number"), mouse);
    fireEvent.click(cell("e3:number"), { detail: 1 });
    expect(marked()).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("leaves the clipboard to an open input", () => {
    render(table([place], some(2)));
    fireEvent.click(cell("e0:place"));
    expect(document.activeElement!.tagName).toBe("TEXTAREA");
    expect(clipboard("copy")).toBeNull();
    clipboard("paste", "x");
    press("Delete");
    expect(server.write).not.toHaveBeenCalled();
  });
});

describe("pasting", () => {
  it("begins at the active cell, adds what is beyond the end and can be taken back", async () => {
    held.entries = [];
    render(
      <>
        {table([number, place], some(3))}
        <UndoHost />
      </>,
    );
    open("e2:number");
    clipboard("paste", "7,5\tHalle\n8\tKeller\n");
    await screen.findByText(/^1 Eintrag geändert, 1 Eintrag angelegt\./);
    expect(server.write.mock.lastCall![0]).toEqual({
      workspaceId: "w",
      baseId: "b",
      tableId: "t",
    });
    expect(sent()).toEqual([
      { id: "e2", version: 1, values: { number: ["7.5"], place: ["Halle"] } },
      { values: { number: ["8"], place: ["Keller"] } },
    ]);
    expect(screen.queryByRole("region", { name: "Ergebnis" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await screen.findByText("1 Eintrag zurückgesetzt.");
    // Based on the version just written, so that later changes of others stay.
    expect(sent()).toEqual([
      { id: "e2", version: 2, values: { number: ["2"], place: ["Ort 2"] } },
    ]);
  });

  it("asks the server who has a pasted name, of whom the table knows only a few", async () => {
    const who = fieldOf("person");
    const paste = async (text: string) => {
      open("e0:person");
      clipboard("paste", text);
      const names = text.split("\n");
      await waitFor(() =>
        expect(server.findNamed).toHaveBeenLastCalledWith(
          expect.objectContaining({ baseId: "b" }),
          names,
        ),
      );
    };
    render(table([who], [entryOf("e0", { person: "former" }), entryOf("e1")]));
    server.findNamed.mockResolvedValueOnce([
      { id: "z", name: "Zoe", member: true },
    ]);
    await paste("zoe\nFrüher");
    const said = await screen.findByRole("region", { name: "Ergebnis" });
    expect(sent()).toEqual([
      { id: "e0", version: 1, values: { person: ["z"] } },
    ]);
    expect(within(said).getByRole("listitem").textContent).toContain(
      "gibt es hier nicht",
    );
    server.findNamed.mockResolvedValueOnce(null);
    await paste("Zoe");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Nichts wurde geändert",
    );
    expect(server.write).toHaveBeenCalledOnce();
  });

  it("keeps saying which values were not taken, also those the server refuses", async () => {
    render(table([number, place], some(3)));
    server.write.mockResolvedValueOnce({
      status: "written",
      results: [
        { version: 2, refused: [{ fieldId: "place", reason: "Zu lang." }] },
        { refused: [], reason: "Inzwischen geändert." },
        { version: 2, refused: [] },
      ],
    });
    open("e0:number");
    clipboard("paste", "viel\tA\n9\tB\n10\t<b>C</b>");
    const said = await screen.findByRole("region", { name: "Ergebnis" });
    // The first row still has its valid value.
    expect(sent()).toHaveLength(3);
    expect(sent()[0]!.values).toEqual({ place: ["A"] });
    expect(
      within(said)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Zeile 1 („Titel e0“), F-number: „viel“. Das ist keine Zahl.",
      "Zeile 1 („Titel e0“), Ort: „A“. Zu lang.",
      "Zeile 2 („Titel e1“): Inzwischen geändert.",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Ergebnis schließen" }));
    expect(screen.queryByRole("region", { name: "Ergebnis" })).toBeNull();
  });

  it("fills an area with a single value, and Delete empties it", async () => {
    render(table([number, place], some(3)));
    open("e0:number");
    press("ArrowDown", { shiftKey: true });
    clipboard("paste", "5");
    await waitFor(() => expect(server.write).toHaveBeenCalledTimes(1));
    expect(sent().map(({ values }) => values)).toEqual([
      { number: ["5"] },
      { number: ["5"] },
    ]);
    await waitFor(() =>
      expect(document.querySelector("[aria-busy=true]")).toBeNull(),
    );
    press("Delete");
    await waitFor(() => expect(server.write).toHaveBeenCalledTimes(2));
    expect(sent().map(({ values }) => values)).toEqual([
      { number: [] },
      { number: [] },
    ]);
  });

  it("writes nothing of too many rows, nor for a reader, who can copy", async () => {
    const view = render(table([number], some(2)));
    open("e0:number");
    clipboard("paste", "1\n".repeat(1001));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "in der Zwischenablage sind 1.001",
    );
    view.unmount();
    render(table([number], some(2), { canEdit: false }));
    open("e1:number");
    expect(clipboard("copy")).toBe("1");
    clipboard("paste", "5");
    press("Delete");
    expect(server.write).not.toHaveBeenCalled();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("has no place for more rows in a sorted table", async () => {
    render(
      table([number], some(2), {
        options: { sort: [{ fieldId: "number", descending: false }] },
      }),
    );
    open("e1:number");
    clipboard("paste", "5\n6\n7");
    expect((await screen.findByText(/keinen Platz/)).textContent).toContain(
      "2 Zeilen",
    );
    expect(sent()).toHaveLength(1);
  });
});

describe("chosen entries", () => {
  const sign = (name: string) =>
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: `„Titel ${name}“ auswählen`,
    });
  const bar = () => screen.getByRole("group", { name: "Auswahl" });

  it("reach from one sign to another, by keyboard alone", async () => {
    render(table([number], some(5)));
    open("e1:name");
    press("ArrowLeft");
    expect(document.activeElement).toBe(sign("e1"));
    fireEvent.click(sign("e1"));
    expect(bar().textContent).toContain("1 ausgewählt");
    press("ArrowDown", { shiftKey: true });
    press("ArrowDown", { shiftKey: true });
    await within(bar()).findByText("3 ausgewählt");
    press("ArrowUp", { shiftKey: true });
    await within(bar()).findByText("2 ausgewählt");
    expect(sign("e2").closest("tr")!.getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(sign("e2"));
    press("Enter");
    expect(document.activeElement!.textContent).toBe("Ändern");
    press("Escape");
    expect(document.activeElement).toBe(cell("e2:name"));
    expect(screen.queryByRole("group", { name: "Auswahl" })).toBeNull();
    press("a", { ctrlKey: true });
    await within(bar()).findByText("5 ausgewählt");
  });

  it("include those that are not loaded, up to 1,000, and follow the entries", async () => {
    render(table([number], some(1200)));
    fireEvent.click(sign("e0"));
    // Ahead of the page, which does not know of the change yet.
    held.entries = held.entries.map((entry) =>
      entry.id === "e700" ? { ...entry, version: 4 } : entry,
    );
    fireEvent.click(
      within(bar()).getByRole("button", { name: "Alle auswählen" }),
    );
    await within(bar()).findByText("1.000 ausgewählt");
    expect(bar().textContent).toContain("Mehr als 1.000 Einträge");
    fireEvent.click(within(bar()).getByRole("button", { name: "Ändern" }));
    const sheet = screen.getByRole("dialog", {
      name: "In 1.000 Einträgen ändern",
    });
    fireEvent.change(selectOf(within(sheet).getByRole("combobox")), {
      target: { value: "number" },
    });
    expect(
      within(sheet).getByRole("button", { name: "Feld leeren" }),
    ).toBeTruthy();
    fireEvent.change(within(sheet).getByRole("spinbutton"), {
      target: { value: "3" },
    });
    server.write.mockImplementationOnce(
      async (_place: unknown, writes: EntryWrite[]) => ({
        status: "written",
        results: writes.map(({ id, version }): EntryWriteResult =>
          id === "e2"
            ? { refused: [], reason: "Inzwischen geändert." }
            : { version: version! + 1, refused: [] },
        ),
      }),
    );
    fireEvent.submit(sheet.querySelector("form")!);
    const said = await screen.findByRole("region", { name: "Ergebnis" });
    expect(said.textContent).toContain("999 Einträge geändert.");
    expect(said.textContent).toContain("„Titel e2“: Inzwischen geändert.");
    expect(sent()).toHaveLength(1000);
    expect(sent()[700]).toEqual({
      id: "e700",
      version: 4,
      values: { number: ["3"] },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Still chosen, and the next change builds on this one.
    expect(bar().textContent).toContain("1.000 ausgewählt");
  });

  it("end with another order", async () => {
    const view = render(table([number], some(3)));
    fireEvent.click(sign("e1"));
    expect(bar()).toBeTruthy();
    view.rerender(
      table([number], some(3), {
        options: { sort: [{ fieldId: "number", descending: true }] },
      }),
    );
    expect(screen.queryByRole("group", { name: "Auswahl" })).toBeNull();
    expect(sign("e1").checked).toBe(false);
  });

  it("begin in the menu of an entry, also in a list", () => {
    render(table([number], some(3), { presentation: "list" }));
    const menu = screen.getByRole("menu", {
      name: "Aktionen für Titel e1",
      hidden: true,
    });
    fireEvent.click(within(menu).getByText("Auswählen"));
    expect(sign("e1").checked).toBe(true);
    fireEvent.click(
      within(bar()).getByRole("button", { name: "Auswahl aufheben" }),
    );
    expect(document.activeElement!.closest("[data-line]")).toBeTruthy();
  });
});
