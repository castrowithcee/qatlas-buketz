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
import { takeOwnTexts } from "@/app/_ui/own-text";
import { dropUnsent, projectKey } from "@/app/_ui/use-save";
import type { BaseEntry } from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { finderOf, WithPeople } from "@/app/_ui/people-test";
import { resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";
import { saveMark } from "@/app/_ui/test-save-mark";

const server = vi.hoisted(() => ({ save: vi.fn(), create: vi.fn() }));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: server.save,
  createEntryAction: server.create,
}));

vi.mock("next/navigation", () => import("./test-address"));
type Follower = {
  concerns: (change: { type: string; kind: string; baseId: string }) => boolean;
  refresh: () => void;
};
const stream = vi.hoisted(() => ({ changed: () => {} }));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: ({ concerns, refresh }: Follower) => {
    // Not what an open entry shows besides.
    if (concerns({ type: "base_entry", kind: "upsert", baseId: "b" }))
      stream.changed = refresh;
    return { refreshed() {}, stop() {} };
  },
}));

// Only stops a wait that hangs: on a busy machine the default of 1 second stops working ones.
configure({ asyncUtilTimeout: 10_000 });

// happy-dom has no popover API.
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
  dropUnsent();
  server.save.mockReset();
  server.create.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** What others change reaches the page through the stream. */
const changeElsewhere = (entries: BaseEntry[]) => {
  held.entries = entries;
  return act(async () => {
    stream.changed();
    await new Promise((resolve) => setTimeout(resolve));
  });
};
const cell = (id: string, scope: ParentNode = document) =>
  scope.querySelector<HTMLElement>(`[data-cell="${id}"]`)!;
const editor = () =>
  document.querySelector<HTMLElement>('div[popover][role="dialog"]')!;
const input = () =>
  editor().querySelector<HTMLInputElement>("input, select, textarea")!;
const submit = () => fireEvent.submit(editor().querySelector("form")!);
const sent = () => {
  const form = Object.fromEntries(server.save.mock.lastCall![1] as FormData);
  return {
    ...form,
    value: JSON.parse(String(form.value)),
    base: JSON.parse(String(form.base)),
  };
};
const saved = (id: string, texts: string[], version = 2) => ({
  status: "saved",
  value: { [id]: texts },
  version,
});
/** A click elsewhere closes a popover. */
const leave = () => {
  const box = editor();
  for (const type of ["beforetoggle", "toggle"]) {
    fireEvent(box, Object.assign(new Event(type), { newState: "closed" }));
  }
};

describe("a value", () => {
  it.each<[BaseFieldType, BaseEntry["values"][string], string, string]>([
    ["text", "alt", "alt", "neu"],
    ["long_text", "alt", "alt", "neu"],
    ["number", 5, "5", "0"],
    ["date", "2027-01-02", "02.01.2027", "2027-03-04"],
    ["checkbox", true, "Ja", "false"],
    ["single_select", "a", "A", "b"],
    ["person", "former", "Früher", "me"],
  ])("of type %s is changed", async (type, value, text, next) => {
    render(table([fieldOf(type)], [entryOf("e", { [type]: value })]));
    const id = `e:${type}`;
    expect(cell(id).textContent).toBe(text);
    fireEvent.click(cell(id));
    expect(document.activeElement).toBe(
      editor().querySelector("button[role=combobox]") ?? input(),
    );
    expect(input().value).toBe(String(value));
    fireEvent.keyDown(input(), { key: "x" });
    fireEvent.change(input(), { target: { value: next } });
    expect(server.save).not.toHaveBeenCalled();
    server.save.mockResolvedValueOnce(saved(type, [next]));
    submit();
    expect(sent()).toMatchObject({
      workspaceId: "w",
      baseId: "b",
      tableId: "t",
      entryId: "e",
      fieldId: type,
      value: { [type]: [next] },
      base: { [type]: [String(value)] },
    });
    await waitFor(() => expect(document.activeElement).toBe(cell(id)));
    expect(editor()).toBeNull();
    expect(saveMark("confirmed", cell(id))).toBeTruthy();
  });

  it("is a person who is searched, whom nothing on the page names", async () => {
    render(
      <WithPeople find={finderOf([{ id: "zoe", name: "Zoe Lang" }])}>
        {table([fieldOf("person")], [entryOf("e")])}
      </WithPeople>,
    );
    fireEvent.click(cell("e:person"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.change(await screen.findByRole("searchbox"), {
      target: { value: "zo" },
    });
    const found = await screen.findByRole("option", { name: /Zoe Lang/ });
    fireEvent.pointerDown(found);
    server.save.mockResolvedValueOnce(saved("person", ["zoe"]));
    fireEvent.click(found);
    expect(sent().value).toEqual({ person: ["zoe"] });
    await waitFor(() => expect(editor()).toBeNull());
    expect(cell("e:person").textContent).toContain("Zoe Lang");
  });

  it("leads to an address and an email, but to nothing else", () => {
    const url = fieldOf("url");
    const email = fieldOf("email");
    const HOST = "qatlas-one.test";
    const values = {
      url: "https://a.example/x",
      email: ["a?cc=b", HOST].join("@"),
    };
    render(table([url, email], [entryOf("e", values)]));
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://a.example/x",
      `mailto:${["a%3Fcc%3Db", HOST].join("@")}`,
    ]);
    expect(links[0]!.getAttribute("rel")).toContain("noreferrer");
    expect(links[0]!.getAttribute("target")).toBe("_blank");
    fireEvent.click(screen.getByRole("button", { name: "F-url ändern" }));
    expect(input().value).toBe("https://a.example/x");
    cleanup();
    render(table([url], [entryOf("e", { url: "javascript:alert(1)" })]));
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("that fills itself or lies elsewhere is only shown", () => {
    const fields = [
      fieldOf("created_by"),
      fieldOf("link"),
      fieldOf("file"),
      fieldOf("file", { id: "nothing" }),
      fieldOf("lookup", {
        reads: {
          type: "number",
          format: { kind: "currency", currency: "EUR" },
          options: [],
        },
      }),
      fieldOf("lookup", { id: "secret", name: "Geheim" }),
      fieldOf("formula"),
      ...["sum", "list", "wrong", "later", "unseen"].map((id) =>
        fieldOf("formula", {
          id,
          reads: { type: "number", format: { kind: "percent" }, options: [] },
        }),
      ),
    ];
    render(
      table(fields, [
        entryOf(
          "e",
          {
            created_by: "me",
            link: ["x", "y"],
            lookup: 5,
            sum: 7.5,
            list: [1, 2],
          },
          {
            links: {
              link: { targets: [{ id: "x", name: "Sander" }], hidden: 1 },
            },
            files: {
              file: {
                files: [
                  {
                    id: "z",
                    name: "Plan.pdf",
                    contentType: "application/pdf",
                    size: 1,
                    version: 1,
                    scanStatus: "clean",
                  },
                ],
                hidden: 1,
                unavailable: 2,
              },
            },
            lookups: { lookup: { hidden: 2, more: 0 } },
            formulas: {
              formula: { status: "unavailable" },
              wrong: {
                status: "error",
                code: "division_by_zero",
                message: "Durch 0 lässt sich nicht teilen",
              },
              later: { status: "not_calculated" },
              unseen: { status: "unavailable" },
            },
          },
        ),
      ]),
    );
    for (const [id, text] of [
      ["created_by", "Anna"],
      ["link", "Sanderund 1 weitereKeine Berechtigung"],
      ["file", "Plan.pdfKeine BerechtigungNicht verfügbar"],
      ["nothing", "–Ohne Wert"],
      ["lookup", "5,00\u00a0€Keine Berechtigung"],
      ["secret", "Keine Berechtigung"],
      ["formula", "Nicht verfügbar"],
      ["sum", "7,5\u00a0%"],
      ["list", "1\u00a0%2\u00a0%"],
      ["wrong", "Fehler: Durch 0 lässt sich nicht teilen"],
      ["later", "Noch nicht berechnet"],
      ["unseen", "Nicht verfügbar"],
    ]) {
      // Links and files open their window, files for readers as well.
      const tag = ["link", "file", "nothing"].includes(id!) ? "BUTTON" : "DIV";
      expect(cell(`e:${id}`).tagName).toBe(tag);
      expect(cell(`e:${id}`).textContent).toBe(text);
    }
  });

  it("is saved at once when chosen with the pointer, several options when told to", async () => {
    render(
      table(
        [fieldOf("single_select"), fieldOf("multi_select")],
        [entryOf("e", { multi_select: ["old"] })],
      ),
    );
    fireEvent.click(cell("e:single_select"));
    fireEvent.pointerDown(input());
    server.save.mockResolvedValueOnce(saved("single_select", ["b"]));
    fireEvent.change(input(), { target: { value: "b" } });
    expect(sent().value).toEqual({ single_select: ["b"] });
    await waitFor(() => expect(editor()).toBeNull());

    fireEvent.click(cell("e:multi_select"));
    fireEvent.pointerDown(input());
    fireEvent.click(within(editor()).getByLabelText("B"));
    expect(server.save).toHaveBeenCalledTimes(1);
    server.save.mockResolvedValueOnce(saved("multi_select", ["b", "old"]));
    submit();
    expect(sent().value).toEqual({ multi_select: ["b", "old"] });
    await waitFor(() =>
      expect(cell("e:multi_select").textContent).toContain("BAlt"),
    );
  });
});

describe("what was entered", () => {
  const number = fieldOf("number");
  const open = (more: Parameters<typeof table>[2] = {}) => {
    const view = render(table([number], [entryOf("e", { number: 5 })], more));
    fireEvent.click(cell("e:number"));
    fireEvent.change(input(), { target: { value: "7" } });
    return view;
  };

  it("is dropped with Escape, and the focus goes back", () => {
    open();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(document.activeElement).toBe(cell("e:number"));
    expect(cell("e:number").textContent).toBe("5");
    expect(sessionStorage.length).toBe(0);
    expect(server.save).not.toHaveBeenCalled();
  });

  it("is saved on leaving, by a click elsewhere and by Tab", async () => {
    open();
    server.save.mockResolvedValueOnce(saved("number", ["7"]));
    leave();
    expect(editor()).toBeNull();
    expect(sent().value).toEqual({ number: ["7"] });
    await waitFor(() =>
      expect(saveMark("confirmed", cell("e:number"))).toBeTruthy(),
    );
    fireEvent.click(cell("e:number"));
    fireEvent.change(input(), { target: { value: "8" } });
    server.save.mockResolvedValueOnce(saved("number", ["8"], 3));
    fireEvent.keyDown(input(), { key: "Tab" });
    fireEvent.blur(input(), { relatedTarget: cell("e:name") });
    expect(sent()).toMatchObject({
      value: { number: ["8"] },
      base: { number: ["7"] },
    });
    expect(document.activeElement).toBe(cell("e:number"));
    await act(async () => {});
  });

  it("stays with the message when it is refused, also after closing", async () => {
    open();
    server.save.mockResolvedValue({ status: "refused", message: "Nein." });
    leave();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "„F-number“ von „Titel e“: Nein.",
      ),
    );
    expect(cell("e:number").textContent).toContain("7");
    fireEvent.click(screen.getByText("Eingabe öffnen"));
    expect(input().value).toBe("7");
    expect(screen.queryByText("Eingabe öffnen")).toBeNull();
  });

  it.each([
    ["of a value", 5, "5"],
    ["of none", undefined, "–Ohne Wert"],
  ])(
    "is told to be lost when the browser cannot read it, in place %s",
    (_name, held, text) => {
      render(
        table(
          [number, fieldOf("text")],
          [entryOf("e", held ? { number: held } : {})],
        ),
      );
      fireEvent.click(cell("e:number"));
      // As a browser tells "12,5x": without a value.
      fireEvent.change(input(), { target: { value: "12" } });
      fireEvent.change(input(), { target: { value: "" } });
      Object.defineProperty(input(), "validity", {
        value: { badInput: true },
      });
      leave();
      // The click that closes it can open another value.
      fireEvent.click(cell("e:text"));
      fireEvent.keyDown(input(), { key: "Escape" });
      expect(editor()).toBeNull();
      expect(screen.getByRole("alert").textContent).toBe(
        "„F-number“ von „Titel e“: Deine Eingabe war unvollständig oder ungültig. Sie ist nicht gespeichert.",
      );
      expect(server.save).not.toHaveBeenCalled();
      expect(cell("e:number").textContent).toBe(text);
      fireEvent.click(screen.getByText("Eingabe öffnen"));
      expect(input().value).toBe(held ? String(held) : "");
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("is based on the value seen on opening, and stands against that of others", async () => {
    open();
    const box = input();
    // Another value and an entry of somebody else, then the same value.
    const changed = entryOf("e", { number: 6 }, { version: 3 });
    await changeElsewhere([entryOf("f"), changed]);
    expect(cell("f:name")).toBeTruthy();
    expect(input()).toBe(box);
    expect(document.activeElement).toBe(box);
    server.save.mockResolvedValueOnce({
      status: "refused",
      message: "Inzwischen geändert.",
      current: { number: ["6"] },
    });
    submit();
    expect(sent().base).toEqual({ number: ["5"] });
    await waitFor(() =>
      expect(
        within(editor()).getByRole("region", {
          name: "Aktueller Stand",
          hidden: true,
        }).textContent,
      ).toContain("6"),
    );
    // Leaving does not decide.
    leave();
    expect(server.save).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Eingabe öffnen"));
    server.save.mockResolvedValueOnce(saved("number", ["7"], 4));
    fireEvent.click(within(editor()).getByText("Deine Eingabe übernehmen"));
    expect(sent()).toMatchObject({
      value: { number: ["7"] },
      base: { number: ["6"] },
    });
    await waitFor(() => expect(editor()).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("can only be copied once the right to edit has ended", async () => {
    const { rerender } = open();
    rerender(
      table([number], [entryOf("e", { number: 5 })], { canEdit: false }),
    );
    expect(editor()).toBeNull();
    expect(cell("e:number").tagName).toBe("DIV");
    expect(cell("e:number").textContent).toBe("5");
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "F-number" })
        .value,
    ).toBe("7");
    fireEvent.click(screen.getByText("Eingabe verwerfen"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("is found again when the whole base is gone, as text alone", () => {
    open();
    expect(takeOwnTexts(projectKey("me", "b"))).toEqual([
      { label: "Angabe", text: "7" },
    ]);
  });
});

describe("the keys", () => {
  it("go from value to value and open one with a click of Enter", () => {
    render(table([fieldOf("number")], [entryOf("e"), entryOf("f")]));
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    expect(document.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(
      1,
    );
    cell("e:name").focus();
    press("ArrowRight");
    press("ArrowDown");
    expect(document.activeElement).toBe(cell("f:number"));
    expect(cell("f:number").tagName).toBe("BUTTON");
  });
});

describe("the sheet of an entry", () => {
  it("shows every field with its description and saves each on its own", async () => {
    const fields = Array.from({ length: 39 }, (_, n) =>
      fieldOf("number", {
        id: `n${n}`,
        name: `Feld ${n}`,
        description: "Wozu",
      }),
    );
    render(table(fields, [entryOf("e", { n38: 1 })]));
    fireEvent.click(screen.getByRole("button", { name: /^Titel e 1$/ }));
    const sheet = screen.getByRole("dialog", { name: "Titel e" });
    // The name is the heading.
    expect(within(sheet).getAllByRole("listitem")).toHaveLength(39);
    fireEvent.click(cell("e:n38", sheet));
    expect(sheet.contains(editor())).toBe(true);
    fireEvent.change(input(), { target: { value: "2" } });
    server.save.mockResolvedValueOnce(saved("n38", ["2"]));
    submit();
    await waitFor(() =>
      expect(document.activeElement).toBe(cell("e:n38", sheet)),
    );
    expect(cell("e:n38", sheet).textContent).toContain("2");
    await changeElsewhere([entryOf("e", { n38: 2, n1: 9 }, { version: 3 })]);
    expect(cell("e:n1", sheet).textContent).toContain("9");
  });
});

/** Values entered one after the other on a phone, with a server that takes its time. */
describe("values that follow each other in the sheet", () => {
  const place = fieldOf("text", { id: "place", name: "Ort" });
  const sheet = () => screen.getByRole("dialog", { name: "Titel e" });
  const enter = (id: string, value: string) => {
    fireEvent.click(cell(`e:${id}`, sheet()));
    fireEvent.change(input(), { target: { value } });
  };
  /** Holds back what the page loads. The answer is what the server had when it was asked. */
  function holdLoads() {
    const waiting: (() => void)[] = [];
    vi.stubGlobal("fetch", async (address: string) => {
      const answer = await answerFetch(address);
      await new Promise<void>((resolve) => waiting.push(resolve));
      return answer;
    });
    return () =>
      act(async () => {
        for (const release of waiting.splice(0)) release();
        await new Promise((resolve) => setTimeout(resolve));
      });
  }
  /** Stores like the server, once the returned function is called. */
  function holdSave() {
    let release!: () => void;
    const begun = new Promise<void>((resolve) => (release = resolve));
    server.save.mockImplementationOnce(async (_previous, form: FormData) => {
      const id = String(form.get("fieldId"));
      const [text] = JSON.parse(String(form.get("value")))[id];
      await begun;
      const now = held.entries[0]!;
      const value = id === "number" ? Number(text) : text;
      const entry = entryOf(
        "e",
        { ...now.values, [id]: value },
        { version: now.version + 1 },
      );
      held.entries = [entry];
      return { ...saved(id, [text], entry.version), entry };
    });
    return () =>
      act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve));
      });
  }
  const show = () => {
    render(table([place, fieldOf("number")], [entryOf("e")]));
    fireEvent.click(cell("e:name"));
  };

  it("are all kept when the page still loads for the one before", async () => {
    show();
    const load = holdLoads();
    enter("place", "Keller");
    const storePlace = holdSave();
    submit();
    await storePlace();
    expect(editor()).toBeNull();

    fireEvent.click(cell("e:number", sheet()));
    const box = input();
    await load();
    expect(input()).toBe(box);
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "80" } });
    await changeElsewhere(held.entries);
    await load();
    expect(input()).toBe(box);
    expect(box.value).toBe("80");
    const storeNumber = holdSave();
    submit();
    expect(sent()).toMatchObject({
      value: { number: ["80"] },
      base: { number: [] },
    });
    await storeNumber();
    await load();
    expect(editor()).toBeNull();
    expect(cell("e:place", sheet()).textContent).toContain("Keller");
    expect(cell("e:number", sheet()).textContent).toContain("80");
    expect(sessionStorage.length).toBe(0);
  });

  it("are not taken back by a load that began before they were saved", async () => {
    show();
    const load = holdLoads();
    enter("number", "80");
    const store = holdSave();
    submit();
    await changeElsewhere(held.entries);
    await store();
    await load();
    await load();
    expect(editor()).toBeNull();
    expect(cell("e:number", sheet()).textContent).toContain("80");
  });

  it("stay beside what somebody else changes in the same entry meanwhile", async () => {
    show();
    enter("number", "80");
    const store = holdSave();
    submit();
    await changeElsewhere([entryOf("e", { place: "Halle" }, { version: 2 })]);
    expect(editor()).toBeTruthy();
    await store();
    expect(editor()).toBeNull();
    expect(cell("e:place", sheet()).textContent).toContain("Halle");
    expect(cell("e:number", sheet()).textContent).toContain("80");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a new entry", () => {
  const add = () =>
    fireEvent.click(screen.getByRole("button", { name: "Eintrag" }));
  const values = () =>
    JSON.parse(
      String((server.create.mock.lastCall![1] as FormData).get("values")),
    );
  const nameInput = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Name" });

  it("is created with its name, and its row takes the focus", async () => {
    render(table([], [entryOf("e")]));
    add();
    expect(document.activeElement).toBe(nameInput());
    fireEvent.change(nameInput(), { target: { value: "Neu" } });
    const entry = entryOf("n", { name: "Neu" });
    held.entries = [entryOf("e"), entry];
    server.create.mockResolvedValueOnce({ status: "created", entry });
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(values()).toEqual({ name: ["Neu"] });
    await waitFor(() => expect(document.activeElement).toBe(cell("n:name")));
    expect(sessionStorage.length).toBe(0);
  });

  it("is the first one of an empty table", async () => {
    render(table([], []));
    fireEvent.click(screen.getByRole("button", { name: "Eintrag anlegen" }));
    fireEvent.change(nameInput(), { target: { value: "Neu" } });
    const entry = entryOf("n", { name: "Neu" });
    held.entries = [entry];
    server.create.mockResolvedValueOnce({ status: "created", entry });
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toBe(cell("n:name")));
    expect(screen.queryByText("Noch keine Einträge")).toBeNull();
  });

  it("is not created on giving up", () => {
    render(table([], [entryOf("e")]));
    add();
    fireEvent.change(nameInput(), { target: { value: "Neu" } });
    fireEvent.keyDown(nameInput(), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(server.create).not.toHaveBeenCalled();
  });

  it("asks in a sheet for required fields without a usable default", async () => {
    const needed = { required: true };
    render(
      table(
        [
          fieldOf("number", { ...needed, defaultValue: 3 }),
          fieldOf("single_select", { ...needed, defaultValue: "old" }),
          fieldOf("date", needed),
          fieldOf("email"),
        ],
        [],
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Eintrag anlegen" }));
    const sheet = screen.getByRole("dialog", { name: "Neuer Eintrag" });
    const names = () =>
      [...sheet.querySelectorAll("input, select, textarea")].map((one) =>
        one.getAttribute("name"),
      );
    expect(names()).toEqual([
      "field.name",
      "field.single_select",
      "field.date",
    ]);
    fireEvent.change(nameInput(), { target: { value: "Neu" } });
    server.create.mockResolvedValueOnce({
      status: "refused",
      message: "„F-number“: Nein.",
      fieldId: "number",
    });
    fireEvent.submit(sheet.querySelector("form")!);
    await waitFor(() =>
      expect(within(sheet).getByRole("alert").textContent).toBe(
        "„F-number“: Nein.",
      ),
    );
    expect(names()).toContain("field.number");
    expect(nameInput().value).toBe("Neu");
  });

  it("opens its sheet where the table does not show it", async () => {
    // The filter of the view leaves the new one out.
    render(table([], [entryOf("e")]));
    add();
    fireEvent.change(nameInput(), { target: { value: "Neu" } });
    server.create.mockResolvedValueOnce({
      status: "created",
      entry: entryOf("n", { name: "Neu" }),
    });
    fireEvent.keyDown(nameInput(), { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "Neu" })).toBeTruthy(),
    );
  });
});

it("says when the formulas take too long for the filter or the order", async () => {
  render(table([], [entryOf("e")]));
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: "calculation_too_long" }, { status: 422 }),
  );
  await changeElsewhere([entryOf("e")]);
  expect(
    await screen.findByText(/Berechnung der Formeln dauert zu lange/),
  ).toBeTruthy();
});

it("tells how many entries still wait for their formulas until none does", async () => {
  held.pendingEntries = 1200;
  render(table([], [entryOf("e")]));
  expect(
    screen.getByText(/Formeln werden neu berechnet/).textContent,
  ).toContain("noch 1.200 Einträge");
  held.pendingEntries = undefined;
  await changeElsewhere([entryOf("e")]);
  await waitFor(() =>
    expect(screen.queryByText(/Formeln werden neu berechnet/)).toBeNull(),
  );
});

describe("a reader", () => {
  it("sees everything and is offered no change", () => {
    render(
      table([fieldOf("number")], [entryOf("e", { number: 5 })], {
        canEdit: false,
      }),
    );
    expect(cell("e:number").tagName).toBe("DIV");
    expect(cell("e:number").textContent).toBe("5");
    expect(screen.queryByRole("button", { name: "Eintrag" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Titel e 5" }));
    const sheet = screen.getByRole("dialog", { name: "Titel e" });
    expect(sheet.querySelector("button[data-cell]")).toBeNull();
    cleanup();
    render(table([], [], { canEdit: false }));
    expect(screen.getByText("Noch keine Einträge")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /anlegen/ })).toBeNull();
  });
});
