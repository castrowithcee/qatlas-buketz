// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppEntry, OpenAppBlock } from "@/lib/apps";
import { offerUndo, UndoHost } from "../undo";
import { dropUnsent } from "../use-save";
import type { AppData, AppEdit, ChangeAnswer, EntryChange } from "./data";
import { AppPageBlocks } from "./page";
import {
  dataOf,
  fields,
  KIND,
  MAKER,
  NAME,
  ORDERS,
  pageOf,
  PRICE,
  red,
  viewOf,
  white,
  wine,
  WORTH,
} from "./test-app";
import { selectOf } from "@/app/_ui/select-test";
import { saveMark } from "@/app/_ui/test-save-mark";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
beforeEach(() => {
  class Observer {
    constructor(readonly tell: (entries: object[]) => void) {}
    observe() {
      this.tell([{ isIntersecting: true }]);
    }
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", Observer);
});
afterEach(() => {
  cleanup();
  act(() => offerUndo(null));
  dropUnsent();
  vi.unstubAllGlobals();
});

const OWNER = "00000000-0000-4000-8000-000000000009";
const jana = { id: "00000000-0000-4000-8000-00000000000a", name: "Jana" };
const omar = { id: "00000000-0000-4000-8000-00000000000b", name: "Omar" };
const editFields = {
  ...fields,
  [KIND]: { ...fields[KIND]!, options: [red, white] },
  [OWNER]: { name: "Zuständig", type: "person" as const },
};

const OFFLINE = () => Promise.reject(new TypeError("Failed to fetch"));

/** Entries that are changed as the server does it: only from the state that the change is based on. */
function store(...all: AppEntry[]) {
  const stateOf = ({ values }: AppEntry) => JSON.stringify(values);
  const told = (entry: AppEntry): AppEntry => ({
    ...entry,
    state: stateOf(entry),
  });
  /** What the view shows, for a change that takes an entry out of it. */
  let filter = (entry: AppEntry): boolean => entry !== undefined;
  const find = (id: string) => all.find((one) => one.id === id && filter(one));
  const values = (id: string) => all.find((one) => one.id === id)!.values;
  const change = vi.fn(
    async (
      _block: string | null,
      entryId: string,
      { state, values: next }: EntryChange,
    ): Promise<ChangeAnswer> => {
      const entry = find(entryId);
      if (!entry) return { status: "refused" };
      if (state !== stateOf(entry)) {
        return { status: "conflict", entry: told(entry) };
      }
      const known = [red, white, jana, omar];
      for (const [id, value] of Object.entries(next)) {
        if (value === "falsch") return { status: "invalid" };
        const one = known.find(({ id }) => id === value) ?? value;
        if (one === null) delete entry.values[id];
        else entry.values[id] = one as AppEntry["values"][string];
      }
      const after = find(entryId);
      return { status: "changed", entry: after ? told(after) : null };
    },
  );
  const edit: AppEdit = {
    inputsKey: "me:app:a:page:p:",
    account: jana,
    change,
  };
  const data: Partial<AppData> = {
    entries: async () => ({
      items: all.filter((one) => filter(one)).map(told),
      next: null,
    }),
    entry: async (id) => {
      const entry = find(id);
      return entry ? told(structuredClone(entry)) : null;
    },
    edit,
  };
  return {
    data,
    change,
    values,
    /** As somebody else does it. */
    set: (id: string, field: string, value: AppEntry["values"][string]) =>
      void (values(id)[field] = value),
    only: (next: typeof filter) => void (filter = next),
    drop: (id: string) =>
      void all.splice(
        all.findIndex((one) => one.id === id),
        1,
      ),
  };
}
type Store = ReturnType<typeof store>;

const block = (
  fieldId: string,
  y: number,
  editable?: boolean,
): OpenAppBlock => ({
  ...{ id: fieldId, x: 0, y, w: 4, h: 2 },
  ...{ type: "field", fieldId, editable },
});
const list = (...ids: string[]) =>
  pageOf(
    [
      block(NAME, 0),
      block(WORTH, 2),
      ...ids.map((id, n) => block(id, 4 + n, true)),
    ],
    { name: "Weine", kind: "list" },
  );

function Shown({
  page,
  data,
}: {
  page: ReturnType<typeof list>;
  data: AppData;
}) {
  const [id, open] = useState<string | null>(null);
  return (
    <>
      <AppPageBlocks
        page={page}
        fields={editFields}
        timeZone="Europe/Berlin"
        data={data}
        choice={{ id, open, close: () => open(null) }}
      />
      <UndoHost />
    </>
  );
}
function show(page: ReturnType<typeof list>, data: Store["data"]) {
  const all = dataOf(data);
  const { rerender } = render(<Shown page={page} data={all} />);
  return {
    again: (next: typeof page) => rerender(<Shown page={next} data={all} />),
  };
}
const price = () =>
  screen.findByRole<HTMLInputElement>("spinbutton", { name: "Preis" });
const enter = (input: HTMLElement, value: string) =>
  act(async () => {
    input.focus();
    fireEvent.change(input, { target: { value } });
  });
const leave = (input: HTMLElement) => act(async () => input.blur());
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const undoButton = () => screen.queryByRole("button", { name: "Rückgängig" });
const comeBack = () =>
  act(async () => void document.dispatchEvent(new Event("visibilitychange")));

describe("a field that the app marks as editable", () => {
  it("is saved when it is left, and taken back", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(list(PRICE), wines.data);
    const input = await price();
    await enter(input, "80");
    expect(saveMark("local")).toBeTruthy();
    expect(wines.change).not.toHaveBeenCalled();
    await leave(input);
    expect(wines.values("wine-1")[PRICE]).toBe(80);
    expect(saveMark("confirmed")).toBeTruthy();
    expect(
      screen.getByText(/„Preis“ von „Wein 1“ ist jetzt „80,00\s€“\./),
    ).toBeTruthy();
    await press("Rückgängig");
    expect(wines.values("wine-1")[PRICE]).toBe(84);
    expect(screen.getByText(/ist wieder „84,00\s€“\./)).toBeTruthy();
    expect(undoButton()).toBeNull();
    expect((await price()).value).toBe("84");
  });

  it("is saved with Enter, and Escape drops what was entered", async () => {
    const wines = store(wine(1, { [MAKER]: "Sander" }));
    show(list(MAKER), wines.data);
    const input = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Weingut",
    });
    await enter(input, "Lorrel");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("Sander");
    await leave(input);
    expect(wines.change).not.toHaveBeenCalled();
    await enter(input, "Bertoldi");
    await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));
    expect(wines.values("wine-1")[MAKER]).toBe("Bertoldi");
  });

  it("takes a choice at once, and offers only whom the app already names", async () => {
    const wines = store(
      wine(1, { [KIND]: red, [OWNER]: omar }),
      wine(2, { [OWNER]: { id: "x", name: "Verborgen" } }),
    );
    show(list(KIND, OWNER), wines.data);
    const kind = selectOf(await screen.findByRole("combobox", { name: "Art" }));
    expect([...kind.options].map(({ text }) => text)).toEqual([
      "Kein Wert",
      "Rot",
      "Weiß",
    ]);
    fireEvent.pointerDown(kind);
    await act(
      async () => void fireEvent.change(kind, { target: { value: "white" } }),
    );
    expect(wines.values("wine-1")[KIND]).toEqual(white);
    const owner = selectOf(screen.getByRole("combobox", { name: "Zuständig" }));
    // The other entry was not opened, so its values are not known here.
    expect([...owner.options].map(({ text }) => text)).toEqual([
      "Kein Wert",
      "Jana",
      "Omar",
    ]);
    fireEvent.pointerDown(owner);
    await act(
      async () => void fireEvent.change(owner, { target: { value: jana.id } }),
    );
    // Nobody names the one before any more, so the server would refuse to set them again.
    // Only the message about the kind before still offers a way back.
    const told = screen.getByText(/ist jetzt „Jana“/).parentElement!;
    expect(
      within(told).queryByRole("button", { name: "Rückgängig" }),
    ).toBeNull();
  });

  it("is only read without a way to change it, without a state, and when it is a link or a formula", async () => {
    const wines = store(wine(1, { [PRICE]: 84, [ORDERS]: ["B-1"] }));
    const { edit, ...readOnly } = wines.data;
    expect(edit).toBeTruthy();
    show(list(PRICE), readOnly);
    expect(await screen.findByText(/^84,00/)).toBeTruthy();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    cleanup();
    show(list(PRICE), {
      ...wines.data,
      entry: async () => wine(1, { [PRICE]: 84 }),
    });
    expect(await screen.findByText(/^84,00/)).toBeTruthy();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    cleanup();
    show(list(ORDERS, WORTH), wines.data);
    expect(await screen.findByText("B-1")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says why a value is not taken and keeps it", async () => {
    const wines = store(wine(1, { [MAKER]: "Sander" }));
    show(list(MAKER), wines.data);
    const input = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Weingut",
    });
    await enter(input, "falsch");
    await leave(input);
    expect(screen.getByRole("alert").textContent).toContain(
      "höchstens 10.000 Zeichen",
    );
    expect(input.value).toBe("falsch");
    await press("Verwerfen");
    expect(input.value).toBe("Sander");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not empty the value for something that is no number", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(list(PRICE), wines.data);
    const input = await price();
    Object.defineProperty(input, "validity", {
      configurable: true,
      value: { badInput: true },
    });
    await enter(input, "");
    await leave(input);
    expect(wines.change).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "Das ist keine Zahl.",
    );
  });
});

describe("changes of others", () => {
  it("are never overwritten without asking", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(list(PRICE), wines.data);
    const input = await price();
    await enter(input, "80");
    wines.set("wine-1", PRICE, 90);
    await leave(input);
    expect(wines.values("wine-1")[PRICE]).toBe(90);
    expect(screen.getByRole("alert").textContent).toContain(
      "inzwischen geändert",
    );
    expect(
      screen.getByRole("region", { name: "Aktueller Stand" }).textContent,
    ).toContain("90,00");
    expect(input.value).toBe("80");
    await press("Deine Eingabe übernehmen");
    expect(wines.values("wine-1")[PRICE]).toBe(80);
    // What is taken back leads to the value of the other person.
    await press("Rückgängig");
    expect(wines.values("wine-1")[PRICE]).toBe(90);
  });

  it("leave a value alone that is just being entered", async () => {
    const wines = store(wine(1, { [PRICE]: 84, [WORTH]: 1 }));
    show(list(PRICE), wines.data);
    const input = await price();
    await enter(input, "80");
    wines.set("wine-1", PRICE, 90);
    wines.set("wine-1", WORTH, 2);
    await comeBack();
    expect(await screen.findByText(/^2,00/)).toBeTruthy();
    expect(input.value).toBe("80");
    expect(document.activeElement).toBe(input);
    await leave(input);
    // Known here already, so nothing was asked for.
    expect(wines.change).not.toHaveBeenCalled();
    await press("Aktuellen Stand behalten");
    expect(input.value).toBe("90");
    expect(wines.values("wine-1")[PRICE]).toBe(90);
  });

  it("are not taken back with the own one", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(list(PRICE), wines.data);
    const input = await price();
    await enter(input, "80");
    await leave(input);
    wines.set("wine-1", PRICE, 70);
    await press("Rückgängig");
    expect(wines.values("wine-1")[PRICE]).toBe(70);
    expect(screen.getByText(/Es wurde nichts zurückgenommen/)).toBeTruthy();
    expect(undoButton()).toBeNull();
    await waitFor(() => expect(input.value).toBe("70"));
  });
});

describe("without an answer", () => {
  it("the input stays and is sent again", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(list(PRICE), wines.data);
    const input = await price();
    wines.change.mockImplementationOnce(OFFLINE);
    await enter(input, "80");
    await leave(input);
    expect(screen.getByRole("alert").textContent).toContain(
      "Der Server hat nicht geantwortet",
    );
    expect(screen.getByText("Speichern fehlgeschlagen")).toBeTruthy();
    expect(input.value).toBe("80");
    await press("Erneut senden");
    expect(wines.values("wine-1")[PRICE]).toBe(80);
    const [first, second] = wines.change.mock.calls;
    expect(second).toEqual(first);
  });

  it("is told at the list when the entry was left, with the way back", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }), wine(2, { [PRICE]: 5 }));
    show(list(PRICE), wines.data);
    const input = await price();
    wines.change.mockImplementationOnce(OFFLINE);
    await enter(input, "80");
    // Without leaving the input first, as with the way back of a phone.
    await act(
      async () =>
        void fireEvent.click(screen.getByRole("button", { name: "Wein 2" })),
    );
    await waitFor(() => expect(wines.change).toHaveBeenCalledOnce());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "„Preis“ von „Wein 1“: Der Server hat nicht geantwortet",
    );
    await press("Eintrag öffnen");
    expect((await price()).value).toBe("80");
    await press("Erneut senden");
    expect(wines.values("wine-1")[PRICE]).toBe(80);
  });

  it("taking back can be tried again", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(list(PRICE), wines.data);
    const input = await price();
    await enter(input, "80");
    await leave(input);
    wines.change.mockImplementationOnce(OFFLINE);
    await press("Rückgängig");
    expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
    await press("Rückgängig");
    expect(wines.values("wine-1")[PRICE]).toBe(84);
  });
});

describe("once the account may not change it any more", () => {
  it("says so without a reason and keeps the input to be copied", async () => {
    const wines = store(wine(1, { [MAKER]: "Sander" }));
    const { again } = show(list(MAKER), wines.data);
    const input = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Weingut",
    });
    wines.change.mockResolvedValueOnce({ status: "refused" });
    await enter(input, "Lorrel");
    await leave(input);
    expect(screen.getByRole("alert").textContent).toContain(
      "Das kannst du hier nicht mehr ändern.",
    );
    expect(input.value).toBe("Lorrel");
    // The app is opened anew, and only to be read by now.
    again(pageOf([block(NAME, 0), block(MAKER, 2)], { kind: "list" }));
    const kept = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Weingut",
    });
    expect([kept.value, kept.readOnly]).toEqual(["Lorrel", true]);
    await press("Eingabe verwerfen");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the input for an entry that is gone", async () => {
    const wines = store(wine(1, { [MAKER]: "Sander" }), wine(2));
    show(list(MAKER), wines.data);
    await screen.findByRole("textbox", { name: "Weingut" });
    fireEvent.click(await screen.findByRole("button", { name: /^Wein 1/ }));
    const input = screen.getByRole("textbox", { name: "Weingut" });
    await enter(input, "Lorrel");
    wines.drop("wine-1");
    await comeBack();
    expect(
      await screen.findByText("Diesen Eintrag gibt es hier nicht"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Weingut" })
          .value,
      ).toBe("Lorrel"),
    );
  });
});

describe("a view", () => {
  const view = viewOf(
    "list",
    { fields: [NAME, PRICE, KIND] },
    { editable: [PRICE] },
  );
  const open = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /^Wein 1/ }));
    return screen.getByRole("dialog", { name: "Wein 1" });
  };

  it("changes the marked fields of an entry in its sheet", async () => {
    const wines = store(wine(1, { [PRICE]: 84, [KIND]: red }));
    show(pageOf([view]), wines.data);
    const sheet = await open();
    expect(within(sheet).queryByRole("combobox")).toBeNull();
    expect(sheet.textContent).toContain("Rot");
    const input = await price();
    await enter(input, "80");
    await leave(input);
    expect(wines.change.mock.calls[0]![0]).toBe("aaaaaaaaaaaa");
    // The one of the page lies behind the sheet.
    await act(
      async () =>
        void fireEvent.click(
          within(sheet).getByRole("button", { name: "Rückgängig" }),
        ),
    );
    expect(wines.values("wine-1")[PRICE]).toBe(84);
    expect(undoButton()).toBeNull();
  });

  it("says when the change takes the entry out of it, with nothing to take back", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }), wine(2, { [PRICE]: 90 }));
    wines.only(({ values }) => Number(values[PRICE]) > 50);
    show(pageOf([view]), wines.data);
    const sheet = await open();
    const input = await price();
    await enter(input, "10");
    await leave(input);
    expect(sheet.textContent).toContain(
      "Damit gehört der Eintrag nicht mehr zu „Knappe Weine“.",
    );
    expect(undoButton()).toBeNull();
    expect(sheet.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Schließen" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Wein 1/ })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: /^Wein 2/ })).toBeTruthy();
  });

  it("saves what was entered when the sheet is closed", async () => {
    const wines = store(wine(1, { [PRICE]: 84 }));
    show(pageOf([view]), wines.data);
    const sheet = await open();
    await enter(await price(), "80");
    await act(
      async () =>
        void fireEvent.click(
          within(sheet).getByRole("button", { name: "Schließen" }),
        ),
    );
    await waitFor(() => expect(wines.values("wine-1")[PRICE]).toBe(80));
  });
});

describe("a board", () => {
  const board = (editable?: string[]) =>
    viewOf(
      "board",
      { fields: [NAME], group: { fieldId: KIND } },
      { ...(editable && { editable }) },
    );
  /** With the columns beside each other, each of them 300 wide. */
  function showBoard(wines: Store, editable?: string[]) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const column = this.closest("section[id^=spalte-]");
        const at = column
          ? [...column.parentElement!.children].indexOf(column)
          : 0;
        const box = { left: at * 300, top: 0, width: 300, height: 600 };
        if (!column) box.width = 3_000;
        return { ...box, right: box.left + box.width, bottom: 600 } as DOMRect;
      },
    );
    show(pageOf([board(editable)]), {
      ...wines.data,
      entries: async (_id, { filter }) => {
        const [condition] = filter!.conditions;
        const [of] = "values" in condition! ? condition.values : [];
        const found = await wines.data.entries!(null, { limit: 9 }, signal);
        return {
          items: found!.items.filter(({ values }) => {
            const kind = values[KIND] as typeof red | undefined;
            return (kind?.id ?? null) === of;
          }),
          next: null,
        };
      },
      summary: async () => ({
        count: 1,
        summary: {},
        groups: [red, white, null].map((value) => ({
          ...{ value, count: 1, summary: {} },
        })),
        moreGroups: false,
      }),
    });
  }
  const { signal } = new AbortController();
  const card = async (name: string) =>
    (
      await screen.findByRole("button", { name: new RegExp(`^${name}`) })
    ).closest("li")!;
  const drag = async (name: string, x: number) => {
    const grip = (await card(name)).querySelector("[data-drag-handle]")!;
    const mouse = { pointerId: 1, button: 0, pointerType: "mouse" };
    await act(async () => {
      fireEvent.pointerDown(grip, { ...mouse, clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { ...mouse, clientX: x, clientY: 50 });
      fireEvent.pointerUp(window, { ...mouse, clientX: x, clientY: 50 });
    });
  };
  afterEach(() => vi.restoreAllMocks());

  it("brings a card to another column, and back", async () => {
    const wines = store(wine(1, { [KIND]: red }));
    showBoard(wines, [KIND]);
    await drag("Wein 1", 350);
    expect(wines.values("wine-1")[KIND]).toEqual(white);
    await waitFor(async () =>
      expect((await card("Wein 1")).closest("section")!.id).toContain("white"),
    );
    await press("Rückgängig");
    expect(wines.values("wine-1")[KIND]).toEqual(red);
    await drag("Wein 1", 650);
    expect(wines.values("wine-1")[KIND]).toBeUndefined();
  });

  it("says when that did not work, and leaves the card where it is", async () => {
    const wines = store(wine(1, { [KIND]: red }));
    showBoard(wines, [KIND]);
    await card("Wein 1");
    wines.change.mockImplementationOnce(OFFLINE);
    await drag("Wein 1", 350);
    expect(screen.getByText(/nicht verschoben\. Keine Antwort/)).toBeTruthy();
    wines.set("wine-1", KIND, white);
    await drag("Wein 1", 650);
    expect(screen.getByText(/nicht verschoben\. Der Eintrag/)).toBeTruthy();
    expect(wines.values("wine-1")[KIND]).toEqual(white);
  });

  it("has no handles where the columns are not to be changed", async () => {
    showBoard(store(wine(1, { [KIND]: red })));
    expect(
      (await card("Wein 1")).querySelector("[data-drag-handle]"),
    ).toBeNull();
  });
});

describe("where nothing can be changed", () => {
  const note = "Für Jana änderbar";
  const reading = (some: Partial<AppData> = {}): AppData => ({
    ...dataOf({
      entries: async () => ({ items: [structuredClone(only)], next: null }),
      entry: async () => structuredClone(only),
    }),
    ...some,
  });
  const only = wine(1, { [PRICE]: 12, [MAKER]: "Sander" });
  const block = (fieldId: string, editable: boolean): OpenAppBlock => ({
    ...{ id: `f${fieldId.slice(-11)}`, x: 0, y: 0, w: 6, h: 1 },
    ...{ type: "field", fieldId, editable },
  });
  const show = (blocks: OpenAppBlock[], kind: "list" | "free", data: AppData) =>
    render(
      <AppPageBlocks
        page={pageOf(blocks, { kind })}
        fields={editFields}
        timeZone="Europe/Berlin"
        data={data}
        choice={{ id: only.id, open() {}, close() {} }}
      />,
    );
  const inputs = () =>
    ["textbox", "spinbutton", "combobox", "checkbox"].flatMap((role) =>
      screen.queryAllByRole(role),
    );

  it("marks the fields that somebody else could change", async () => {
    const blocks = [block(PRICE, true), block(MAKER, false)];
    show(blocks, "list", reading({ editableNote: note }));
    const price = (await screen.findByText("Preis")).closest("dl")!;
    expect(within(price).getByText(note)).toBeTruthy();
    expect(screen.getAllByText(note)).toHaveLength(1);
    expect(inputs()).toEqual([]);
  });

  it("says nothing without a note", async () => {
    show([block(PRICE, true)], "list", reading());
    await screen.findByText("Preis");
    expect(screen.queryByText(/änderbar/)).toBeNull();
    expect(inputs()).toEqual([]);
  });

  it("marks them in the sheet of an entry, too", async () => {
    const view = viewOf(
      "table",
      { fields: [NAME, PRICE] },
      { editable: [PRICE] },
    );
    show([view], "free", reading({ editableNote: note }));
    fireEvent.click(await screen.findByRole("button", { name: /^Wein 1/ }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText(note)).toBeTruthy();
    expect(inputs()).toEqual([]);
  });
});
