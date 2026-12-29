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
import type { AnchorHTMLAttributes, MouseEvent } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  past,
  resetAddress,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/test-address";
import type { AppEditor as Opened } from "@/lib/apps";
import type { AppDocument, AppPage } from "@/lib/apps/format";
import { LABEL, MAKER, NAME, wine } from "../apps/test-app";
import { AppEditor } from "./app-editor";
import type { SaveAnswer } from "./session";
import {
  documentOf,
  draftOf,
  editorOf,
  frame,
  free,
  LOW,
  ME,
  note,
  options,
  TODAY,
  WINE,
  WINES,
} from "./test-draft";
import { selectOf } from "@/app/_ui/select-test";

const ruleId = "50000000-0000-4000-8000-000000000001";
const server = vi.hoisted(() => ({
  save: vi.fn(),
  createPage: vi.fn(),
  load: vi.fn(),
  told: null as null | ((change: object) => void),
}));
const publication = vi.hoisted(() => ({
  preview: vi.fn(),
  publish: vi.fn(),
  list: vi.fn(),
  version: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("./publication-actions", () => ({
  previewAppPublicationAction: publication.preview,
  publishAppAction: publication.publish,
  listAppVersionsAction: publication.list,
  loadAppVersionAction: publication.version,
  restoreAppVersionAction: publication.restore,
}));
vi.mock("./actions", () => ({
  saveAppDraftAction: server.save,
  createAppPageAction: server.createPage,
  loadAppEditorAction: server.load,
}));
vi.mock("../follow-changes", async (original) => ({
  ...(await original<object>()),
  followChanges: (following: {
    concerns: (change: object) => boolean;
    refresh: () => void;
  }) => {
    server.told = (change) => {
      if (following.concerns(change)) following.refresh();
    };
    return { stop() {}, refreshed() {} };
  },
}));
vi.mock(
  "next/navigation",
  () =>
    import("@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/test-address"),
);
vi.mock("next/link", () => ({
  default: ({
    onNavigate,
    prefetch,
    ...link
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: MouseEvent) => void;
    prefetch?: boolean;
  }) => (
    <a
      {...link}
      data-prefetch={prefetch}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.(event);
      }}
    />
  ),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
/** Of the first entry. */
const FIRST = "50000000-0000-4000-8000-000000000001";
let entries: ReturnType<typeof vi.fn>;
beforeEach(() => {
  resetAddress();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  class Observer {
    constructor(readonly tell: (entries: object[]) => void) {}
    observe() {
      this.tell([{ isIntersecting: true }]);
    }
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  entries = vi.fn(async (path: string) => {
    const [, entryId] = /entries\/([^/?]+)$/.exec(path) ?? [];
    const all = [
      { ...wine(1, { [MAKER]: "Sander" }), id: FIRST },
      { ...wine(2, { [MAKER]: "Lorrel" }), id: MAKER },
    ];
    const body = entryId
      ? all.find(({ id }) => id === entryId)
      : { data: all, nextCursor: null };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", entries);
  server.save
    .mockReset()
    .mockImplementation(
      async ({
        version,
        document,
      }: {
        version: number;
        document: AppDocument;
      }): Promise<SaveAnswer> => ({
        ...{ status: "saved", version: version + 1 },
        draft: draftOf(document, version + 1),
      }),
    );
  server.load.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(page: AppPage, more: Partial<Opened> = {}) {
  const opened = editorOf(draftOf(documentOf(page)), more);
  await act(
    async () =>
      void render(
        <AppEditor
          workspaceId="w"
          appId={`app-${Math.random()}`}
          accountId={ME}
          opened={opened}
        />,
      ),
  );
  return opened;
}
const canvas = () => screen.getByRole("application");
const blocks = () =>
  within(canvas())
    .queryAllByRole("group")
    .map((block) => block.getAttribute("aria-label"));
const block = (name: RegExp) => within(canvas()).getByRole("group", { name });
const press = (key: string, more: object = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...more });
const said = () =>
  screen.getAllByRole("status").find((one) => one.className === "sr-only")!
    .textContent;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const saveState = () =>
  document.querySelector<HTMLElement>("[data-save-state]")!.textContent;
/** Until everything is stored. */
const saved = () =>
  act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));

describe("with the keyboard", () => {
  it("reaches the blocks as they are read, moves and sizes them, and tells every step", async () => {
    await open(free(note("low", 4), note("top", 0)));
    expect(blocks()).toEqual([
      "Text „top“, Spalte 1, Zeile 1, 12 breit, 1 hoch",
      "Text „low“, Spalte 1, Zeile 5, 12 breit, 1 hoch",
    ]);
    block(/top/).focus();
    press("ArrowLeft", { shiftKey: true });
    expect(said()).toBe("Text „top“: Spalte 1, Zeile 1, 11 breit, 1 hoch.");
    press("ArrowDown", { shiftKey: true });
    press("ArrowRight");
    expect(said()).toBe("Text „top“: Spalte 2, Zeile 1, 11 breit, 2 hoch.");
    press("ArrowRight");
    expect(said()).toMatch(/Weiter geht es nicht\.$/);
    for (let n = 0; n < 5; n++) press("ArrowDown");
    // Behind the other one by now, and still the one that the keys move.
    expect(blocks()).toEqual([
      "Text „low“, Spalte 1, Zeile 5, 12 breit, 1 hoch",
      "Text „top“, Spalte 2, Zeile 6, 11 breit, 2 hoch",
    ]);
    expect(document.activeElement).toBe(block(/top/));
    expect(block(/top/).getAttribute("aria-current")).toBe("true");
    press("Escape");
    expect(block(/top/).getAttribute("aria-current")).toBeNull();
    expect(document.activeElement).toBe(block(/top/));
  });

  it("removes a block, goes on to the next one and takes it back", async () => {
    await open(free(note("a", 0), note("b", 1), note("c", 2)));
    block(/„a“/).focus();
    press("Delete");
    expect(blocks()).toHaveLength(2);
    expect(said()).toBe("Text „a“ entfernt.");
    expect(document.activeElement).toBe(block(/„b“/));
    press("z", { ctrlKey: true });
    expect(blocks()).toHaveLength(3);
    expect(said()).toBe("Rückgängig gemacht.");
    press("Z", { metaKey: true, shiftKey: true });
    expect(blocks()).toHaveLength(2);
    press("z", { ctrlKey: true });
    press("y", { ctrlKey: true });
    expect(blocks()).toHaveLength(2);
    // With the one that had the focus the next key does not get lost.
    press("Delete");
    press("Backspace");
    expect(blocks()).toEqual([]);
    press("z", { ctrlKey: true });
    expect(blocks()).toHaveLength(1);
  });

  it("takes a movement back as one step, however many keys it was", async () => {
    await open(free(note("a", 0), note("b", 1)));
    block(/„a“/).focus();
    for (let n = 0; n < 3; n++) press("ArrowDown");
    expect(blocks()[0]).toMatch(/„b“, Spalte 1, Zeile 2/);
    fireEvent.click(button("Rückgängig"));
    expect(blocks()[0]).toMatch(/„a“, Spalte 1, Zeile 1/);
    expect(button("Rückgängig")).toHaveProperty("disabled", true);
    fireEvent.click(button("Wiederholen"));
    expect(blocks()[1]).toMatch(/„a“, Spalte 1, Zeile 4/);
  });

  it("leaves the keys to an input", async () => {
    await open(free(note("a", 0)));
    fireEvent.click(block(/„a“/));
    const height = screen.getByLabelText("Höhe");
    act(() => height.focus());
    fireEvent.change(height, { target: { value: "1" } });
    fireEvent.change(height, { target: { value: "12" } });
    expect(blocks()[0]).toMatch(/12 hoch$/);
    press("z", { ctrlKey: true });
    expect(blocks()[0]).toMatch(/12 hoch$/);
    fireEvent.change(height, { target: { value: "99" } });
    expect(blocks()[0]).toMatch(/12 hoch$/);
    fireEvent.click(button("Rückgängig"));
    expect(blocks()[0]).toMatch(/1 hoch$/);
  });
});

describe("adding a block", () => {
  it("puts it at the first free place, chosen and with the focus, and saves it", async () => {
    await open(free(note("a", 0), note("b", 8)));
    expect(button(/^Text/)).toBeTruthy();
    fireEvent.click(button("Ansicht"));
    expect(blocks()[1]).toBe(
      "Ansicht „Knappe Weine“, Spalte 1, Zeile 2, 12 breit, 6 hoch",
    );
    expect(document.activeElement).toBe(block(/Ansicht/));
    expect(said()).toMatch(/^Ansicht „Knappe Weine“ eingefügt: Spalte 1/);
    expect(block(/Ansicht/).textContent).toContain(
      "Zeigt seinen Inhalt, sobald gespeichert ist.",
    );
    expect(entries).not.toHaveBeenCalled();
    expect(saveState()).toBe("Wird gespeichert");
    await saved();
    expect(saveState()).toBe("Gespeichert");
    const [sent] = server.save.mock.calls[0]!;
    expect(sent).toMatchObject({ workspaceId: "w", version: 1 });
    expect(sent.document.pages[0].blocks[2]).toMatchObject({
      ...{ type: "view", viewId: LOW, x: 0, y: 1, w: 12, h: 6 },
    });
    await waitFor(() =>
      expect(block(/Ansicht/).textContent).toContain("Wein 1"),
    );
  });

  it("offers only what the page can show, and says why something cannot be added", async () => {
    await open(free());
    expect(screen.queryByRole("button", { name: "Feld" })).toBeNull();
    const chart = button("Diagramm");
    expect(chart.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(chart.getAttribute("aria-describedby")!)!
        .textContent,
    ).toBe("In dieser Base ist noch kein Diagramm als Ansicht geteilt.");
    fireEvent.click(chart);
    expect(blocks()).toEqual([]);
    fireEvent.click(button("Kennzahl"));
    expect(blocks()).toEqual([
      "Kennzahl „Wert im Lager“, Spalte 1, Zeile 1, 4 breit, 2 hoch",
    ]);
  });
});

describe("a page of kind list", () => {
  const field = (id: string, x: number, fieldId: string) =>
    ({ ...frame(id, x, 0, 4, 2), type: "field", fieldId }) as const;
  const wines = (...of: AppPage["blocks"]): AppPage => ({
    ...{ id: WINE, name: "Weine", kind: "list", tableId: WINES, blocks: of },
  });
  const asked = () =>
    entries.mock.calls.map(([path]) =>
      String(path)
        .replace(/^.*\/pages\/\w+\//, "")
        .replace(/\?.*$/, ""),
    );

  it("lets another entry be chosen, and nothing in a block be used", async () => {
    await open(wines(field("maker", 0, MAKER)));
    await waitFor(() => expect(canvas().textContent).toContain("Sander"));
    fireEvent.click(await screen.findByRole("button", { name: "Wein 2" }));
    await waitFor(() => expect(canvas().textContent).toContain("Lorrel"));
    expect(
      block(/Feld „Weingut“/).firstElementChild!.hasAttribute("inert"),
    ).toBe(true);
  });

  it("draws forms and buttons, without anything to send or press", async () => {
    await open(
      wines(
        {
          ...frame("form", 0, 0, 5, 7),
          type: "form",
          tableId: WINES,
          title: "Neuer Wein",
          fields: [{ fieldId: MAKER }],
        },
        { ...frame("press", 0, 7, 3, 1), type: "button", ruleId, label: "Los" },
      ),
    );
    await waitFor(() =>
      expect(block(/^Knopf „Los“/).textContent).toContain("nichts gesendet"),
    );
    const form = block(/^Formular „Neuer Wein“/);
    expect(form.querySelector("fieldset")!.disabled).toBe(true);
    expect(form.querySelector("[type=submit]")).toBeNull();
  });

  it("adds the fields that are not there yet, and loads only the entry anew", async () => {
    await open(wines(field("name", 0, NAME)));
    await waitFor(() => expect(canvas().textContent).toContain("Wein 1"));
    const before = asked();
    expect(before).toEqual(["entries", `entries/${FIRST}`]);
    fireEvent.click(button("Feld"));
    expect(blocks()[1]).toMatch(/^Feld „Weingut“, Spalte 5, Zeile 1/);
    fireEvent.click(button("Verknüpfte Einträge"));
    expect(blocks()[2]).toMatch(/^Verknüpfte Einträge „Bestellungen“/);
    await saved();
    await waitFor(() => expect(canvas().textContent).toContain("Sander"));
    expect(asked().slice(before.length)).toEqual([`entries/${FIRST}`]);
    // Moving it loads nothing.
    block(/Weingut/).focus();
    press("ArrowDown");
    await saved();
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(asked()).toHaveLength(before.length + 1);
  });

  it("explains a block that leads nowhere, which can still be moved and removed", async () => {
    const page = wines(field("gone", 0, LABEL));
    const gap = {
      ...{ pageId: WINE, blockId: page.blocks[0]!.id, part: "field" },
      ...{ id: LABEL, reason: "missing", value: false },
    };
    await open(page, {
      draft: draftOf(documentOf(page), 1, { gaps: [gap as never] }),
    });
    const gone = block(/^Feld, Spalte 1/);
    expect(gone.textContent).toContain("Ein Feld gibt es nicht mehr.");
    gone.focus();
    press("ArrowRight");
    expect(blocks()[0]).toMatch(/Spalte 2/);
    press("Delete");
    expect(blocks()).toEqual([]);
  });

  it("goes on when a field is deleted meanwhile", async () => {
    const page = wines(field("maker", 0, MAKER));
    const opened = await open(page);
    await waitFor(() => expect(canvas().textContent).toContain("Sander"));
    const [table] = options.tables;
    const gap = {
      ...{ pageId: WINE, blockId: page.blocks[0]!.id, part: "field" },
      ...{ id: MAKER, reason: "missing", value: false },
    };
    server.load.mockResolvedValue({
      ...opened,
      draft: draftOf(documentOf(page), 1, { gaps: [gap as never] }),
      options: {
        ...options,
        tables: [
          { ...table!, fields: table!.fields.filter(({ id }) => id !== MAKER) },
        ],
      },
    });
    await act(async () =>
      server.told!({
        ...{ type: "base_field", id: MAKER, kind: "delete" },
        baseId: options.baseId,
      }),
    );
    expect(block(/^Feld, /).textContent).toContain(
      "Ein Feld gibt es nicht mehr.",
    );
  });
});

describe("what others do", () => {
  const draftChanged = (version: number, id: string) =>
    act(async () =>
      server.told!({
        ...{ type: "base_app_draft", id, version, kind: "upsert" },
        baseId: options.baseId,
      }),
    );
  const appId = () =>
    /entwurf|apps\/([^/]+)\/bearbeiten/.exec(
      screen.getByRole("link", { name: "Heute" }).getAttribute("href")!,
    )![1]!;

  it("is shown at once and told, but not what the editor stored itself", async () => {
    const opened = await open(free(note("a", 0)));
    block(/„a“/).focus();
    press("ArrowDown");
    await saved();
    await draftChanged(2, appId());
    expect(server.load).not.toHaveBeenCalled();
    server.load.mockResolvedValue({
      ...opened,
      draft: draftOf(documentOf(free(note("c", 0))), 3),
    });
    await draftChanged(3, appId());
    expect(blocks()).toEqual(["Text „c“, Spalte 1, Zeile 1, 12 breit, 1 hoch"]);
    const news =
      "Mia Vogt hat den Entwurf geändert. Du siehst jetzt den neuen Stand.";
    expect(said()).toContain(news);
    expect(screen.getAllByText(news)).not.toHaveLength(0);
  });

  it("stops saving and asks when there is something of the own, both ways", async () => {
    const theirs = documentOf(free(note("c", 0)));
    server.save.mockResolvedValueOnce({
      status: "conflict",
      draft: draftOf(theirs, 2),
    });
    await open(free(note("a", 0)));
    block(/„a“/).focus();
    press("ArrowDown");
    await saved();
    expect(saveState()).toBe("Nicht gespeichert");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/^Mia Vogt hat den Entwurf geändert, /);
    fireEvent.click(button("Neuen Stand laden"));
    expect(blocks()[0]).toMatch(/„c“/);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(button("Rückgängig"));
    expect(blocks()[0]).toMatch(/„a“, Spalte 1, Zeile 2/);
    server.save.mockResolvedValueOnce({
      status: "conflict",
      draft: draftOf(theirs, 3),
    });
    await saved();
    fireEvent.click(button("Meinen Stand behalten"));
    await saved();
    expect(server.save.mock.lastCall![0].version).toBe(3);
    expect(saveState()).toBe("Gespeichert");
    expect(blocks()[0]).toMatch(/„a“, Spalte 1, Zeile 2/);
    fireEvent.click(button("Rückgängig"));
    expect(blocks()[0]).toMatch(/„c“/);
  });
});

it("says what is in the way of saving, by the block that it is about", async () => {
  await open(free(note("a", 0)));
  fireEvent.click(button("Ansicht"));
  server.save.mockImplementationOnce(async ({ document }) => ({
    status: "refused",
    gaps: [
      {
        ...{ pageId: TODAY, blockId: document.pages[0].blocks[1].id },
        ...{ part: "view", id: LOW, reason: "missing", value: false },
      },
    ],
    issues: [],
  }));
  await saved();
  expect(screen.getByRole("alert").textContent).toContain(
    "Seite „Heute“, Ansicht „Knappe Weine“: Die Ansicht gibt es nicht mehr.",
  );
  press("Delete");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(saveState()).toBe("Gespeichert");
});

describe("settings", () => {
  const sent = () => server.save.mock.lastCall![0].document.pages;
  const enter = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("takes a text that is typed as one step, and who sees the block", async () => {
    await open(free(note("a", 0)));
    fireEvent.click(block(/„a“/));
    act(() => screen.getByLabelText("Text").focus());
    enter("Text", "Hal");
    await saved();
    enter("Text", "Hallo");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Text").value).toBe(
      "Hallo",
    );
    fireEvent.click(screen.getByLabelText("Nur Verwalter der Base"));
    await saved();
    expect(sent()[0].blocks[0]).toMatchObject({
      text: "Hallo",
      visibleTo: [],
    });
    fireEvent.click(screen.getByLabelText("Alle mit Zugang zur App"));
    await saved();
    expect(sent()[0].blocks[0]).not.toHaveProperty("visibleTo");
    fireEvent.click(button("Rückgängig"));
    fireEvent.click(button("Rückgängig"));
    fireEvent.click(button("Rückgängig"));
    expect(blocks()[0]).toMatch(/„a“/);
    expect(button("Rückgängig")).toHaveProperty("disabled", true);
  });

  it("does not take a page without a name, and says why", async () => {
    await open(free());
    act(() => screen.getByLabelText("Name").focus());
    enter("Name", " ");
    expect(screen.getByRole("alert").textContent).toMatch(
      /braucht einen Namen/,
    );
    await saved();
    expect(server.save).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Heute" })).toBeTruthy();
  });

  it("names what goes with the former table, and fills the page anew when that is wanted", async () => {
    const [table] = options.tables;
    const other = { ...table!, id: LABEL, name: "Kunden" };
    await open(
      {
        ...{ id: WINE, name: "Weine", kind: "list", tableId: WINES },
        blocks: [{ ...frame("f", 0, 0, 4, 2), type: "field", fieldId: MAKER }],
      },
      { options: { ...options, tables: [table!, other] } },
    );
    const change = (how: string) => {
      fireEvent.change(selectOf(screen.getByLabelText("Tabelle")), {
        target: { value: LABEL },
      });
      const sheet = screen.getByRole("dialog", { name: "Tabelle wechseln?" });
      expect(sheet.textContent).toContain("Feld „Weingut“");
      fireEvent.click(within(sheet).getByRole("button", { name: how }));
    };
    change("Nur wechseln");
    await saved();
    expect(sent()[0]).toMatchObject({ tableId: LABEL, blocks: [] });
    fireEvent.click(button("Rückgängig"));
    expect(blocks()).toHaveLength(1);
    change("Wechseln und neu füllen");
    await saved();
    expect(sent()[0]).toMatchObject({
      ...{ tableId: LABEL, subtitleFieldId: MAKER },
      blocks: [{ fieldId: NAME, large: true }, {}, {}, { type: "linked" }],
    });
    fireEvent.click(button("Rückgängig"));
    expect(blocks()).toHaveLength(1);
  });
});

describe("managing pages", () => {
  const names = () =>
    within(screen.getByRole("navigation", { name: "Seiten" }))
      .queryAllByRole("link")
      .map((link) => link.textContent);
  function add(name: string) {
    fireEvent.click(button("Seite anlegen"));
    const sheet = screen.getByRole("dialog", { name: "Seite anlegen" });
    fireEvent.change(within(sheet).getByLabelText("Name"), {
      target: { value: name },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Anlegen" }));
  }
  const choose = (page: string, action: string) => {
    const menu = screen.getByRole("menu", {
      name: `Aktionen für Seite „${page}“`,
      hidden: true,
    });
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: action, hidden: true }),
    );
  };

  beforeAll(() => {
    HTMLElement.prototype.hidePopover ??= () => {};
  });

  it("begins an app without pages, orders them and takes a deletion back", async () => {
    await open(free(), { draft: draftOf(documentOf()) });
    add("Weine");
    expect(window.location.pathname).toMatch(/\/bearbeiten\/\w{12}$/);
    add("Lager");
    expect(names()).toEqual(["Weine", "Lager"]);
    choose("Lager", "Nach oben");
    expect(names()).toEqual(["Lager", "Weine"]);
    choose("Lager", "Seite löschen");
    expect(names()).toEqual(["Weine"]);
    fireEvent.click(button("Zurückholen"));
    expect(names()).toEqual(["Lager", "Weine"]);
    // Undone down to nothing, the address leaves the page that is gone.
    for (let n = 0; n < 3; n++) fireEvent.click(button("Rückgängig"));
    expect(names()).toEqual([]);
    expect(window.location.pathname).toMatch(/\/bearbeiten$/);
  });

  it("adds no page when the sheet was closed before it was made", async () => {
    await open(free(), { draft: draftOf(documentOf()) });
    fireEvent.click(button("Seite anlegen"));
    const sheet = within(screen.getByRole("dialog", { name: "Seite anlegen" }));
    fireEvent.change(sheet.getByLabelText("Name"), {
      target: { value: "Zahlen" },
    });
    fireEvent.click(sheet.getByRole("radio", { name: /^Dashboard/ }));
    let made: (answer: object) => void = () => {};
    server.createPage.mockReturnValueOnce(
      new Promise((resolve) => (made = resolve)),
    );
    fireEvent.click(sheet.getByRole("button", { name: "Anlegen" }));
    fireEvent.click(sheet.getByRole("button", { name: "Abbrechen" }));
    await act(async () => made({ status: "created", page: free() }));
    expect(names()).toEqual([]);
  });

  it("adds a page with views once the server has them, and says why a template is not offered", async () => {
    const opened = await open(free(), { draft: draftOf(documentOf()) });
    server.load.mockResolvedValue(opened);
    fireEvent.click(button("Seite anlegen"));
    const sheet = within(screen.getByRole("dialog", { name: "Seite anlegen" }));
    const template = (name: RegExp) => sheet.getByRole("radio", { name });
    expect(template(/^Galerie.*fehlt ein Feld vom Typ Datei/)).toHaveProperty(
      ...(["disabled", true] as const),
    );
    fireEvent.click(template(/^Dashboard/));
    const submit = async () => {
      await act(async () => {
        fireEvent.click(sheet.getByRole("button", { name: "Anlegen" }));
      });
    };
    await submit();
    expect(sheet.getByRole("alert").textContent).toMatch(/braucht einen Namen/);
    fireEvent.change(sheet.getByLabelText("Name"), {
      target: { value: " Zahlen " },
    });
    server.createPage.mockResolvedValueOnce({ status: "unfit_table" });
    await submit();
    expect(sheet.getByRole("alert").textContent).toMatch(/fehlt inzwischen/);
    expect(names()).toEqual([]);
    const page = {
      ...free({ ...frame("view", 0, 0, 4, 2), type: "view", viewId: LOW }),
      name: "Zahlen",
    };
    server.createPage.mockResolvedValueOnce({ status: "created", page });
    await submit();
    expect(server.createPage).toHaveBeenLastCalledWith({
      ...{ baseId: options.baseId, tableId: WINES },
      ...{ template: "dashboard", name: "Zahlen" },
    });
    expect(names()).toEqual(["Zahlen"]);
    await saved();
    expect(server.save.mock.lastCall![0].document.pages).toEqual([page]);
    expect(server.load).toHaveBeenCalled();
  });
});

it("asks before it is left with something unsaved", async () => {
  await open(free(note("a", 0)));
  const back = screen.getByRole("link", { name: "Editor verlassen" });
  server.save.mockRejectedValue(new TypeError("Failed to fetch"));
  block(/„a“/).focus();
  press("ArrowDown");
  fireEvent.click(back);
  const sheet = await screen.findByRole("dialog", {
    name: "Editor verlassen?",
  });
  expect(saveState()).toBe("Nicht gespeichert");
  fireEvent.click(within(sheet).getByRole("button", { name: "Abbrechen" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(blocks()[0]).toMatch(/Zeile 2/);
});

describe("the sign-in", () => {
  const preview = () =>
    screen.getByRole("region", { name: "Vorschau der Anmeldeseite" });
  const enter = (label: string, value: string) => {
    const input = screen.getByLabelText(label);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
  };

  it("is set up beside its preview and saved with the draft", async () => {
    await open(free(note("a", 0)));
    fireEvent.click(screen.getByRole("link", { name: "Anmeldeseite" }));
    expect(window.location.pathname).toMatch(/\/bearbeiten\/anmeldung$/);
    expect(preview().textContent).toMatch(/^Lager.*Anmeldung über Buketz$/);
    // Nothing of a page can be added here.
    expect(screen.queryByRole("button", { name: /^Text/ })).toBeNull();
    fireEvent.click(button("Links"));
    fireEvent.click(button("Weinberg"));
    enter("Überschrift", "Willkommen");
    enter("Hinweis am Ende", "Frag Jana");
    fireEvent.click(screen.getByLabelText("Symbol der App zeigen"));
    expect(preview().textContent).toMatch(/^Willkommen.*Frag Jana/);
    expect(button("Links").getAttribute("aria-pressed")).toBe("true");
    await saved();
    expect(server.save.mock.calls.at(-1)![0].document.signIn).toEqual({
      ...{ layout: "left", heading: "Willkommen", note: "Frag Jana" },
      background: { kind: "scene", name: "vineyard" },
      showsSymbol: false,
    });
    fireEvent.click(button("Rückgängig"));
    fireEvent.click(button("Rückgängig"));
    expect(preview().textContent).not.toContain("Frag Jana");
    expect(window.location.pathname).toMatch(/\/bearbeiten\/anmeldung$/);
  });

  it("says when strangers do not see it, and shows the color for a picture that is gone", async () => {
    const id = "50000000-0000-4000-8000-000000000009";
    const app = {
      ...{ ...documentOf(free(note("a", 0))) },
      signIn: {
        ...{ layout: "center" as const, showsSymbol: true },
        background: { kind: "file" as const, fileId: id },
      },
    };
    const gap = {
      ...{ pageId: null, blockId: null, id },
      ...{ part: "picture" as const, reason: "missing" as const },
    };
    await open(free(), {
      draft: draftOf(app, 1, { gaps: [gap] }),
      app: { ...editorOf(draftOf(app)).app, signIn: "off" },
    });
    fireEvent.click(screen.getByRole("link", { name: "Anmeldeseite" }));
    expect(preview().querySelector("img")).toBeNull();
    expect(screen.getByText(/ist abgeschaltet, dass Fremde/)).toBeTruthy();
  });
});

it("only shows the draft while the base is archived", async () => {
  await open(free(note("a", 0)), { isArchived: true });
  expect(screen.getByText(/^Die Base ist archiviert\./)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Text/ })).toBeNull();
  block(/„a“/).focus();
  press("ArrowDown");
  press("Delete");
  expect(blocks()[0]).toMatch(/Zeile 1,/);
  press("Enter");
  expect(screen.getByLabelText("Breite").closest("fieldset")!.disabled).toBe(
    true,
  );
});

it("tells that apps are not built on a phone, with the way to the app once there is one", async () => {
  const link = () => screen.queryByRole("link", { name: "App öffnen" });
  await open(free());
  expect(screen.getByText("Apps baust du am Rechner oder Tablet")).toBeTruthy();
  expect(link()).toBeTruthy();
  cleanup();
  await open(free(), {
    app: {
      name: "Lager",
      icon: null,
      color: null,
      isPublished: false,
      publication: "never",
      signIn: "shown",
    },
  });
  expect(link()).toBeNull();
});

it("shows another page without the server, with a way back in the browser", async () => {
  const pages = documentOf(free(note("a", 0)), {
    ...{ id: "nnnnnnnnnnnn", name: "Morgen", kind: "free" as const },
    blocks: [note("b", 0)],
  });
  await open(free(), { draft: draftOf(pages) });
  fireEvent.click(screen.getByRole("link", { name: "Morgen" }));
  expect(blocks()[0]).toMatch(/„b“/);
  expect(window.location.pathname).toMatch(/\/bearbeiten\/nnnnnnnnnnnn$/);
  expect(past).toBeDefined();
});

const preview = (more: object = {}) => ({
  version: 1,
  token: "t1",
  hasChanges: true,
  grantCount: 0,
  visible: [
    {
      tableId: WINES,
      name: "Weine",
      fields: [
        {
          ...{ fieldId: MAKER, name: "Weingut", audience: "all" },
          ways: [{ kind: "value" }],
          hiddenSources: true,
        },
      ],
    },
  ],
  writable: [],
  entries: [],
  publicly: null,
  gaps: [],
  viewsTooLarge: false,
  ...more,
});
const changed = () =>
  editorOf(draftOf(documentOf(free(note("top", 0)))), {
    app: {
      ...{ name: "Lager", icon: null, color: null },
      ...{ isPublished: false, publication: "never", signIn: "shown" },
    },
  });
const press1 = (name: string | RegExp) =>
  act(async () => void fireEvent.click(button(name)));
const sheet = () => screen.getByRole("dialog");
const inSheet = (name: string) => within(sheet()).getByRole("button", { name });

describe("publishing", () => {
  beforeEach(() => {
    publication.preview.mockReset();
    publication.publish.mockReset();
  });

  it("is off with its reason while nothing has changed", async () => {
    await open(free(note("top", 0)));
    const off = button("Veröffentlichen");
    expect(off.getAttribute("aria-disabled")).toBe("true");
    await press1("Veröffentlichen");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(said()).toContain("nichts geändert");
  });

  it("shows what becomes visible, a changed preview without publishing, and then publishes once", async () => {
    publication.preview.mockResolvedValue({
      status: "ok",
      preview: preview(),
    });
    publication.publish
      .mockResolvedValueOnce({
        status: "changed",
        preview: preview({ token: "t2" }),
      })
      .mockResolvedValue({ status: "published" });
    server.load.mockResolvedValue(undefined);
    await open(free(note("top", 0)), changed());
    expect(document.querySelector("[data-publication]")!.textContent).toBe(
      "Entwurf",
    );
    await press1("Veröffentlichen");
    expect(sheet().textContent).toContain("Weingut für alle mit Zugang");
    expect(sheet().textContent).toContain("die du nicht siehst");
    expect(sheet().textContent).toContain("Noch hat niemand Zugang");

    await act(async () => void fireEvent.click(inSheet("Veröffentlichen")));
    expect(sheet().textContent).toContain("Es wurde nichts veröffentlicht");

    await act(async () => {
      const publish = inSheet("Veröffentlichen");
      fireEvent.click(publish);
      fireEvent.click(publish);
    });
    expect(publication.publish).toHaveBeenCalledTimes(2);
    expect(publication.publish.mock.calls[1]![0].token).toBe("t2");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(said()).toContain("Alle mit Zugang sehen jetzt diese Fassung.");
    expect(document.querySelector("[data-publication]")!.textContent).toBe(
      "Veröffentlicht",
    );
  });

  it("says apart from that what everybody gets of a public app", async () => {
    const { visible } = preview();
    const news = {
      pages: [{ id: "p", name: "Übersicht" }],
      forms: [{ pageId: TODAY, blockId: "f", title: "Weinprobe" }],
      visible,
      entries: [
        {
          ...{ tableId: WINES, tableName: "Weine", pageId: "p" },
          ...{ pageName: "Übersicht", blockId: "b", reason: "filter" },
          audience: "all",
        },
      ],
    };
    const show = async (publicly: object) => {
      publication.preview.mockResolvedValue({
        status: "ok",
        preview: preview({ visible: [], publicly, hasEditLinks: true }),
      });
      await open(free(note("top", 0)), changed());
      await press1("Veröffentlichen");
      return sheet().textContent;
    };
    const told = await show(news);
    expect(told).toContain("Neu im Internet sichtbar");
    expect(told).toContain("1 SeiteÜbersicht");
    expect(told).toContain("Das liest und sendet dann jeder mit dem Link");
    expect(told).toContain("kann die eigenen Angaben über einen geheimen");
    // On a page that everybody opened before.
    expect(told).toContain("„Weinprobe“ auf der Seite „Heute“");
    expect(told).toContain("„Weine“ auf der Seite „Übersicht“: mehr Einträge");
    expect(told).toContain("Weingut");
    expect(told).toContain("Für alle mit Zugang wird nichts neu sichtbar.");
    expect(told).not.toContain("Noch hat niemand Zugang");
    cleanup();
    expect(
      await show({ pages: [], forms: [], visible: [], entries: [] }),
    ).toContain("Im Internet wird nichts neu sichtbar.");
  });

  it("says when no answer came, and offers the preview again", async () => {
    publication.preview.mockResolvedValue({
      status: "ok",
      preview: preview(),
    });
    publication.publish.mockRejectedValue(new Error("offline"));
    server.load.mockResolvedValue(undefined);
    await open(free(note("top", 0)), changed());
    await press1("Veröffentlichen");
    await act(async () => void fireEvent.click(inSheet("Veröffentlichen")));
    expect(sheet().textContent).toContain("ist nicht sicher");
    expect(inSheet("Vorschau neu laden")).toBeTruthy();
  });
});

describe("earlier versions", () => {
  const old = documentOf(free(note("old", 0, "Alt")));
  beforeEach(() => {
    const by = { type: "account", tokenName: null, account: { name: "Mia" } };
    const at = "2026-01-01T10:00:00.000Z";
    publication.list.mockReset().mockResolvedValue({
      status: "ok",
      items: [{ number: 1, publishedAt: at, publishedBy: by }],
      next: null,
    });
    publication.version.mockReset().mockResolvedValue({
      status: "ok",
      version: {
        ...{ number: 1, publishedAt: at, publishedBy: by },
        ...{ document: old, places: [], gaps: [] },
      },
    });
    publication.restore.mockReset().mockResolvedValue({
      status: "restored",
      draft: draftOf(old, 2),
    });
    server.load.mockResolvedValue(undefined);
  });
  const restore = async () => {
    await press1("Weitere Aktionen");
    await act(
      async () =>
        void fireEvent.click(
          screen.getByRole("menuitem", { name: "Frühere Fassungen" }),
        ),
    );
    await press1(/Fassung 1$/);
    await press1("Als Entwurf zurückholen");
    await press1("Zurückholen");
  };

  it("brings one back as a step that undo takes back, without publishing", async () => {
    await open(free(note("top", 0)));
    await restore();
    expect(blocks()).toEqual([expect.stringContaining("Text „Alt“")]);
    expect(publication.publish).not.toHaveBeenCalled();
    await press1("Rückgängig");
    expect(blocks()).toEqual([expect.stringContaining("Text „top“")]);
  });

  it("does not get past changes that are not saved", async () => {
    server.save.mockRejectedValue(new Error("offline"));
    await open(free(note("top", 0)));
    block(/top/).focus();
    press("ArrowDown");
    await restore();
    expect(publication.restore).not.toHaveBeenCalled();
    expect(sheet().textContent).toContain("Es wurde nichts zurückgeholt");
  });
});
