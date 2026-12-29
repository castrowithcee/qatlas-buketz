// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TargetHit } from "@/lib/links/targets";
import { RESTRICTED_NOTE } from "../../link-targets";
import type { PageBaseReaders } from "@/lib/bases";
import { readAddress } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/view-options";
import {
  openBasePicker,
  openButtonPicker,
  openChartPicker,
  openFigurePicker,
  openFormPicker,
  openNewBase,
} from "../boards/open";
import { block, closeEditors, openEditor, p } from "../test-editor";
import type { LoadTitles } from "../titles";
import { LiveBlocks, type BaseSource } from "./live";
import { NewBaseSheet } from "./new-sheet";
import { PartSheet } from "./part-sheet";
import { BaseSheet } from "./sheet";
import { selectOf } from "@/app/_ui/select-test";

const server = vi.hoisted(() => ({
  create: vi.fn(),
  choices: vi.fn(),
  preview: vi.fn(),
  createBase: vi.fn(),
  formSetup: vi.fn(),
  saveForm: vi.fn(),
  buttons: vi.fn(),
  entries: vi.fn(),
}));
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/part-actions",
  () => ({
    loadFormSetupAction: server.formSetup,
    savePageFormAction: server.saveForm,
    loadButtonsAction: server.buttons,
    findEntriesAction: server.entries,
  }),
);
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/actions",
  () => ({
    createPageViewAction: server.create,
    loadBaseChoicesAction: server.choices,
    previewPageBaseAction: server.preview,
    createPageBaseAction: server.createBase,
  }),
);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  closeEditors();
  vi.useRealTimers();
  for (const action of Object.values(server)) action.mockReset();
});
const wait = () => act(() => vi.advanceTimersByTimeAsync(500));
function allowModals() {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
}

describe("a base on a page", () => {
  type Answer = Awaited<ReturnType<LoadTitles>>;
  const seen: Answer = [
    { kind: "base", id: "b1", title: "Lager", href: "/bases/b1" },
  ];
  const open = async (load: LoadTitles, liveBlocks?: LiveBlocks) => {
    const opened = openEditor(
      [block("base", "a", { base: "b1", view: "v1" }), p("Text")],
      load,
      undefined,
      undefined,
      undefined,
      { liveBlocks },
    );
    await wait();
    return opened;
  };

  it("has a place for its entries as long as it is seen", async () => {
    let answer = seen;
    const bases = new LiveBlocks();
    const { view } = await open(async () => answer, bases);
    const [shown] = bases.read();
    expect(shown).toMatchObject({ baseId: "b1", viewId: "v1", name: "Lager" });
    expect(view.dom.contains(shown!.element)).toBe(true);

    // The right to see it is gone, or it lies in the trash.
    answer = [];
    bases.changed();
    await wait();
    expect(bases.read()).toEqual([]);
    expect(view.dom.contains(shown!.element)).toBe(false);
    expect(view.dom.querySelector("[data-block=base]")!.textContent).toBe(
      "Base: Keine Berechtigung",
    );
    answer = seen;
    bases.changed();
    await wait();
    expect(bases.read()).toHaveLength(1);
  });

  it("is only named without a place for its entries", async () => {
    const { view } = await open(async () => seen);
    const shown = view.dom.querySelector("[data-block=base]")!;
    expect(shown.textContent).toBe("Base: Lager");
    expect(view.dom.querySelector("[data-live-base]")).toBeNull();
  });

  it("names another view in a step of its own, which undo takes back", async () => {
    const bases = new LiveBlocks();
    const { outline, undo } = await open(async () => seen, bases);
    act(() => bases.read()[0]!.setView!("v2"));
    expect(outline()).toBe('base[base=b1,view=v2]() p("Text")');
    expect(bases.read()[0]!.viewId).toBe("v2");
    undo();
    expect(outline()).toBe('base[base=b1,view=v1]() p("Text")');
    expect(bases.read()[0]!.viewId).toBe("v1");
  });

  it("has places for a form and a button, whose settings change in one step", async () => {
    const button = { base: "b1", field: "f1", entry: "e1", label: "Los" };
    const bases = new LiveBlocks();
    const { outline, undo, view } = openEditor(
      [
        block("form", "a", { base: "b1", form: "v1" }),
        block("button", "b", button),
        p("Text"),
      ],
      async () => seen,
      ...[undefined, undefined, undefined],
      { liveBlocks: bases },
    );
    await wait();
    const parts = () => bases.read().map(({ part }) => part);
    const pressed = { type: "button", fieldId: "f1", entryId: "e1" };
    expect(parts()).toEqual([
      { type: "form", formId: "v1" },
      { ...pressed, label: "Los" },
    ]);
    const [form, second] = bases.read().map(({ element }) => element);
    const before = outline();

    act(() =>
      bases.read()[1]!.setPart!({
        ...{ type: "button", fieldId: "f2", entryId: "e2" },
        label: "Weiter",
      }),
    );
    expect(outline()).toContain("entry=e2");
    expect(parts()[1]).toMatchObject({ fieldId: "f2", label: "Weiter" });
    // The same places, so that nothing that was entered or has the focus is lost.
    expect(bases.read().map(({ element }) => element)).toEqual([form, second]);
    undo();
    expect(outline()).toBe(before);

    form!.innerHTML = "<input>";
    const input = form!.querySelector("input")!;
    for (const key of ["Backspace", "Enter", "x"]) {
      expect(fireEvent.keyDown(input, { key })).toBe(true);
    }
    // Somebody else writes above it.
    act(() => view.dispatch(view.state.tr.insertText("Neu ", 3)));
    expect(form!.contains(input)).toBe(true);
    expect(view.dom.contains(form!)).toBe(true);
  });

  it("keeps keys, the clipboard and dragging among its entries apart from the text", async () => {
    const bases = new LiveBlocks();
    const { page, view } = await open(async () => seen, bases);
    const { element } = bases.read()[0]!;
    element.innerHTML =
      "<div data-live-bar><b>Lager</b><button>Menü</button></div><input>";
    const before = page();
    const selection = view.state.selection;
    const field = element.querySelector("input")!;
    for (const key of ["Backspace", "Delete", "Enter", "x"]) {
      expect(fireEvent.keyDown(field, { key })).toBe(true);
    }
    for (const type of ["cut", "paste", "dragstart", "drop"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      expect(field.dispatchEvent(event), type).toBe(true);
    }
    fireEvent.mouseDown(element.querySelector("button")!);
    expect(page()).toEqual(before);
    expect(view.state.selection.eq(selection)).toBe(true);
  });
});

describe("BaseSheet", () => {
  const hit = (title: string, restricted = false): TargetHit<"base"> => ({
    kind: "base",
    id: `id-${title}`,
    title,
    shortId: null,
    symbol: null,
    place: "",
    restricted,
  });
  const table = { id: "t1", name: "Artikel" };
  const view = (name: string, shared: boolean) => ({
    id: `view-${name}`,
    name,
    shared,
    presentation: "table",
    query: `?ansicht=${name}`,
  });

  async function open(hits: TargetHit<"base">[], picker = openBasePicker) {
    allowModals();
    const source: BaseSource = {
      pageId: "p",
      blocks: new LiveBlocks(),
      canCreate: true,
      find: async (text) =>
        hits.filter(({ title }) => title.toLowerCase().includes(text)),
    };
    const opened = openEditor([p()]);
    render(<BaseSheet editor={opened.editor} source={source} />);
    act(() => void opened.apply(picker));
    await wait();
    return opened;
  }

  it("puts a base with a view of its own into the page, all with the keyboard", async () => {
    server.choices.mockResolvedValue({
      tables: [table],
      tableId: "t1",
      views: [view("Knapp", true), view("Meine", false)],
    });
    server.create.mockResolvedValue({
      status: "done",
      view: { id: "own", version: 1 },
    });
    const editor = await open([hit("Kunden"), hit("Lager", true)]);
    const field = screen.getByRole("searchbox", { name: "Base suchen" });
    expect(document.activeElement).toBe(field);
    expect(screen.getByText(RESTRICTED_NOTE)).toBeTruthy();
    fireEvent.change(field, { target: { value: "lag" } });
    await wait();
    fireEvent.keyDown(field, { key: "Enter" });
    await wait();
    // Also where the view is chosen.
    expect(screen.getByText(RESTRICTED_NOTE)).toBeTruthy();
    const own = screen.getByRole("button", { name: /^Eigene Ansicht/ });
    expect(document.activeElement).toBe(own);
    fireEvent.click(own);
    await wait();
    expect(server.create.mock.lastCall![0]).toEqual({
      pageId: "p",
      baseId: "id-Lager",
      tableId: "t1",
      query: "",
    });
    editor.type("x");
    expect(editor.outline()).toBe('base[base=id-Lager,view=own]() p("x")');
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names a shared view, but copies a personal one", async () => {
    server.choices.mockResolvedValue({
      tables: [table, { id: "t2", name: "Kisten" }],
      tableId: "t1",
      views: [view("Knapp", true), view("Meine", false)],
    });
    server.create.mockResolvedValue({ status: "refused", message: "Voll." });
    const editor = await open([hit("Lager")]);
    fireEvent.click(screen.getByRole("button", { name: /Lager/ }));
    await wait();
    const tables = selectOf(screen.getByRole("combobox", { name: "Tabelle" }));
    fireEvent.change(tables, { target: { value: "t2" } });
    await wait();
    expect(server.choices).toHaveBeenLastCalledWith("id-Lager", "t2");
    fireEvent.click(screen.getByRole("button", { name: /^Meine/ }));
    await wait();
    expect(server.create.mock.lastCall![0]).toMatchObject({
      query: "?ansicht=Meine",
    });
    expect(screen.getByText("Voll.")).toBeTruthy();
    expect(editor.outline()).toBe("p()");
    fireEvent.click(screen.getByRole("button", { name: /^Knapp/ }));
    expect(editor.outline()).toBe("base[base=id-Lager,view=view-Knapp]() p()");
  });

  it.each([
    [openChartPicker, /^Neues Diagramm/, undefined],
    [openFigurePicker, /^Neue Kennzahl/, "number"],
  ] as const)(
    "makes a chart for the place, or takes one of the base",
    async (picker, name, kind) => {
      server.choices.mockResolvedValue({
        tables: [table],
        tableId: "t1",
        views: [
          view("Knapp", true),
          { ...view("Umsatz", true), presentation: "chart" },
        ],
      });
      server.create.mockResolvedValue({
        status: "done",
        view: { id: "own", version: 1 },
      });
      const editor = await open([hit("Lager")], picker);
      fireEvent.click(screen.getByRole("button", { name: /Lager/ }));
      await wait();
      expect(screen.getByRole("button", { name: /^Umsatz/ })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Knapp/ })).toBeNull();
      const own = screen.getByRole("button", { name });
      expect(document.activeElement).toBe(own);
      fireEvent.click(own);
      await wait();
      const { query } = server.create.mock.lastCall![0] as { query: string };
      const asked = readAddress(new URLSearchParams(query));
      expect(asked.presentation).toBe("chart");
      expect(asked.options.chart?.kind).toBe(kind);
      expect(editor.outline()).toBe("base[base=id-Lager,view=own]() p()");
    },
  );

  it("embeds a base that has no table yet", async () => {
    server.choices.mockResolvedValue({ tables: [], tableId: null, views: [] });
    const editor = await open([hit("Leer")]);
    fireEvent.click(screen.getByRole("button", { name: /Leer/ }));
    await wait();
    fireEvent.click(screen.getByRole("button", { name: /^Base einbetten/ }));
    expect(editor.outline()).toBe("base[base=id-Leer]() p()");
  });
});

describe("PartSheet", () => {
  const field = (id: string, name: string) => ({
    ...{ id, name, type: "text" as const, options: [] },
    ...{ asked: true, preset: true, demanded: id === "f1" },
  });
  const tables = [
    { id: "t1", name: "Weine", fields: [field("f1", "Name")] },
    { id: "t2", name: "Bestellungen", fields: [field("f2", "Nummer")] },
  ];
  async function open(picker: typeof openFormPicker) {
    allowModals();
    const hit: TargetHit<"base"> = {
      ...{ kind: "base", id: "b1", title: "Lager", place: "" },
      ...{ shortId: null, symbol: null, archived: false, restricted: true },
    };
    const source: BaseSource = {
      ...{ pageId: "p", blocks: new LiveBlocks(), canCreate: true },
      find: async () => [hit],
    };
    const opened = openEditor([p()]);
    render(<PartSheet editor={opened.editor} source={source} />);
    act(() => void opened.apply(picker));
    await wait();
    fireEvent.click(screen.getByRole("button", { name: /Lager/ }));
    await wait();
    expect(screen.getByText(RESTRICTED_NOTE)).toBeTruthy();
    return opened;
  }
  const press = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name }));
    await wait();
  };

  it("sets up a form for the place and puts it into the page", async () => {
    server.formSetup.mockResolvedValue({ tables, stored: null });
    server.saveForm.mockResolvedValueOnce({ status: "refused", message: "Nö" });
    server.saveForm.mockResolvedValueOnce({ status: "done", formId: "n1" });
    const editor = await open(openFormPicker);
    const table = screen.getByRole("combobox", { name: "Tabelle" });
    expect(document.activeElement).toBe(table);
    fireEvent.change(selectOf(table), { target: { value: "t2" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Titel" }), {
      target: { value: "Neue Bestellung" },
    });
    await press("Einfügen");
    expect(screen.getByText("Nö")).toBeTruthy();
    expect(editor.outline()).toBe("p()");
    await press("Einfügen");
    expect(server.saveForm).toHaveBeenLastCalledWith({
      ...{ pageId: "p", baseId: "b1", tableId: "t2" },
      settings: { title: "Neue Bestellung", fields: [{ fieldId: "f2" }] },
    });
    expect(editor.outline()).toBe("form[base=b1,form=n1]() p()");
    expect(screen.queryByRole("dialog")).toBeNull();
    editor.undo();
    expect(editor.outline()).toBe("p()");
  });

  it("says why there is no button, and takes one for an entry found by its name", async () => {
    server.buttons.mockResolvedValueOnce([]);
    await open(openButtonPicker);
    expect(screen.getByText(/noch keine Regel mit Knopf/)).toBeTruthy();
    cleanup();

    const button = { tableId: "t1", tableName: "Weine", usable: true };
    server.buttons.mockResolvedValue([
      { ...button, fieldId: "f7", label: "Alt", usable: false },
      { ...button, fieldId: "f8", label: "Inventur anstoßen" },
    ]);
    server.entries.mockResolvedValue({
      hits: [{ id: "e1", name: "Riesling" }],
      more: false,
    });
    const editor = await open(openButtonPicker);
    const insert = screen.getByRole<HTMLButtonElement>("button", {
      name: "Einfügen",
    });
    expect(insert.disabled).toBe(true);
    await press("Eintrag auswählen");
    await press("Riesling");
    expect(server.entries).toHaveBeenLastCalledWith("b1", "t1", "");
    await press("Einfügen");
    expect(editor.outline()).toBe(
      "button[base=b1,field=f8,entry=e1,label=Inventur anstoßen]() p()",
    );
  });
});

describe("NewBaseSheet", () => {
  const readers = (seen: string, names: string[]): PageBaseReaders => ({
    seen,
    isPrivate: false,
    readers: [
      {
        kind: "group",
        id: "g",
        name: "Vertrieb",
        roleName: "Leser",
        external: false,
        members: { count: 3, externalCount: 1 },
        leadsManage: false,
      },
      ...names.map((name) => ({
        kind: "user" as const,
        id: name,
        name,
        roleName: "Bearbeiter",
        external: name === "Kunde",
      })),
    ],
    personCount: names.length + 3,
    externalCount: 1 + names.filter((name) => name === "Kunde").length,
    leftOut: [{ name: "Gerda", reason: "share" }],
    hiddenCount: 2,
  });
  async function open() {
    allowModals();
    const opened = openEditor([p()]);
    render(<NewBaseSheet editor={opened.editor} pageId="p" />);
    act(() => void opened.apply(openNewBase));
    return opened;
  }
  const submit = async () => {
    // As Enter in the name does.
    fireEvent.submit(
      screen.getByRole("textbox", { name: "Name" }).closest("form")!,
    );
    await wait();
  };
  const button = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Base anlegen" });

  it("says who gets access before anything can be made, and embeds the base", async () => {
    server.preview.mockResolvedValue({
      status: "ok",
      readers: readers("s1", ["Kunde", "Mia"]),
    });
    server.createBase.mockResolvedValue({
      status: "done",
      baseId: "b9",
      viewId: "v9",
    });
    const editor = await open();
    const name = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Name",
    });
    expect(document.activeElement).toBe(name);
    expect(name.value).toBe("Neue Base");
    expect(button().disabled).toBe(true);
    fireEvent.submit(name.closest("form")!);
    await wait();
    expect(server.createBase).not.toHaveBeenCalled();

    expect(
      screen.getByText(/außer dir 5 Personen, davon 2 extern/),
    ).toBeTruthy();
    const rows = screen
      .getByRole("list", { name: "Zugriff erhalten" })
      .querySelectorAll("li");
    expect([...rows].map((row) => row.textContent)).toEqual([
      expect.stringMatching(
        /^Vertrieb3 Personen, davon 1 extern.*nicht mit.*Leser$/,
      ),
      expect.stringMatching(/Kunde.*Gast, externBearbeiter$/),
      expect.stringMatching(/Mia.*Bearbeiter$/),
    ]);
    const leftOut = screen.getByRole("list", {
      name: "Keinen Zugriff erhalten",
    });
    expect(leftOut.textContent).toContain("Gerda: Nur die Seite ist geteilt");
    expect(leftOut.textContent).toContain("2 Gruppen, die du nicht siehst");

    fireEvent.change(name, { target: { value: "Inventar" } });
    await submit();
    expect(server.createBase).toHaveBeenCalledExactlyOnceWith({
      pageId: "p",
      name: "Inventar",
      seen: "s1",
    });
    editor.type("x");
    expect(editor.outline()).toBe('base[base=b9,view=v9]() p("x")');
    expect(screen.queryByRole("dialog")).toBeNull();
    editor.undo();
    editor.undo();
    expect(editor.outline()).toBe("p()");
  });

  it("shows a changed access and waits for another confirmation", async () => {
    server.preview.mockResolvedValue({
      status: "ok",
      readers: readers("s1", []),
    });
    server.createBase.mockResolvedValue({
      status: "changed",
      readers: readers("s2", ["Neu"]),
    });
    const editor = await open();
    await wait();
    await submit();
    expect(screen.getByRole("alert").textContent).toContain(
      "inzwischen geändert",
    );
    expect(screen.getByText("Neu")).toBeTruthy();
    // Another Enter does not confirm it by accident.
    expect(document.activeElement).toBe(
      screen.getByRole("group", { name: "Wer Zugriff erhält" }),
    );
    expect(editor.outline()).toBe("p()");
    await submit();
    expect(server.createBase.mock.lastCall![0]).toMatchObject({ seen: "s2" });
  });

  it("gives nobody else access on request, also when the access is unknown", async () => {
    server.preview.mockRejectedValue(new Error("offline"));
    server.createBase.mockResolvedValue({
      status: "refused",
      message: "Geht nicht.",
    });
    const editor = await open();
    await wait();
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Nur ich" }));
    expect(screen.queryByRole("list")).toBeNull();
    await submit();
    expect(server.createBase.mock.lastCall![0]).toMatchObject({ seen: null });
    expect(screen.getByRole("alert").textContent).toBe("Geht nicht.");
    expect(editor.outline()).toBe("p()");
  });
});
