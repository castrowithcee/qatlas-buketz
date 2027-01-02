// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PageField } from "@/lib/fields";
import {
  createPageFieldAction,
  savePageFieldAction,
} from "./page-field-actions";
import type { FieldsOfPage } from "./page-fields";
import { PageProperties } from "./page-properties";
import { finderOf, pickPerson, WithPeople } from "./people-test";
import { selectOf } from "./select-test";
import { dropUnsent } from "./use-save";

vi.mock("./page-label-actions", () => ({ savePageLabelsAction: vi.fn() }));
vi.mock("./page-field-actions", () => ({
  savePageFieldAction: vi.fn(),
  createPageFieldAction: vi.fn(),
}));
vi.mock("./page-review-actions", () => ({
  setPageReviewAction: vi.fn(),
  checkPageReviewAction: vi.fn(),
}));
vi.mock("./page-tree-store", () => ({ reloadPlace: vi.fn() }));

const field = (more: Partial<PageField>): PageField => ({
  id: "t",
  name: "Freigegeben von",
  description: "",
  type: "text",
  archived: false,
  selectable: true,
  own: false,
  options: null,
  ...more,
});
const option = (id: string, name: string, active = true) => ({
  ...{ id, name, active, color: "blue" as const, icon: null, version: 1 },
});
const text = field({});
const number = field({ id: "n", name: "Etat", type: "number", own: true });
const stand = field({
  ...{ id: "s", name: "Stand", type: "single_select" },
  options: [
    option("o1", "Offen"),
    option("o2", "Fertig"),
    option("o3", "Alt", false),
  ],
});
const areas = field({
  ...{ id: "m", name: "Bereiche", type: "multi_select" },
  options: [option("b", "Lager"), option("a", "Verkauf")],
});

const shown = (custom: Partial<FieldsOfPage>, more = {}): ReactNode => (
  <WithPeople find={finderOf([{ id: "mira", name: "Mira" }])}>
    <PageProperties
      canChange
      accountId="a"
      place={{ kind: "project", id: "r" }}
      pageId="page"
      version={3}
      labels={[]}
      offered={[]}
      review={null}
      custom={{ fields: [], values: {}, people: [], scopes: [], ...custom }}
      {...more}
    />
  </WithPeople>
);
const add = () => screen.getByRole("button", { name: "Eigenschaft" });
const line = (name: string) =>
  document.querySelector<HTMLElement>(`[data-property="${name}"]`);
const value = (name: string) =>
  document.querySelector<HTMLElement>(`[data-tip="${name} ändern"]`);
const settle = () => act(async () => {});
const askForField = async () => {
  await act(async () =>
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Eigenes Feld", hidden: true }),
    ),
  );
  return screen.findByRole("listbox", { name: "Eigenes Feld" });
};
const pick = async (list: HTMLElement, name: string | RegExp) => {
  fireEvent.click(within(list).getByRole("option", { name }));
  await settle();
};
const search = async (typed: string) => {
  const input = screen.getByRole("searchbox");
  // React Aria goes by what the browser says about it before.
  act(() => {
    input.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText" }),
    );
  });
  fireEvent.change(input, { target: { value: typed } });
  await settle();
};
const key = async (key: string) => {
  fireEvent.keyDown(document.activeElement!, { key });
  await settle();
};
const sent = () =>
  vi
    .mocked(savePageFieldAction)
    .mock.calls.map(([{ fieldId, value, base }]) => [fieldId, value, base]);

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  let version = 3;
  vi.mocked(createPageFieldAction).mockReset();
  vi.mocked(savePageFieldAction).mockReset();
  vi.mocked(savePageFieldAction).mockImplementation(async ({ value }) => ({
    ...{ status: "saved", value, version: ++version },
  }));
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

it("shows readers what is filled, by the names of options and people, and nothing to use", () => {
  const who = field({ id: "p", name: "Prüferin", type: "person" });
  const { container } = render(
    shown(
      {
        fields: [
          areas,
          { ...number, archived: true, selectable: false },
          who,
          stand,
        ],
        values: { m: ["a", "b"], n: 12.5, p: "mira", s: "o3" },
        people: [{ id: "mira", name: "Mira" }],
      },
      { canChange: false },
    ),
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(
    [...container.querySelectorAll("#customFields > [data-property]")].map(
      ({ textContent }) => textContent,
    ),
  ).toEqual([
    "BereicheLager, Verkauf",
    "Etat12,5",
    expect.stringMatching(/^Prüferin.*Mira$/),
    "StandAlt (deaktiviert)",
  ]);
});

it("offers the fields without a value, those of the project first", async () => {
  render(shown({ fields: [areas, number, text, stand], values: { s: "o1" } }));
  const list = await askForField();
  expect(
    within(list)
      .getAllByRole("option")
      .map(({ textContent }) => textContent),
  ).toEqual(["EtatZahl", "BereicheMehrfachauswahl", "Freigegeben vonText"]);
  await search("gibt es nicht");
  expect(within(list).queryByText(/Etat|Bereiche|Freigegeben/)).toBeNull();
  expect(
    screen.getByText(/Kein passendes Feld\. Neue Felder legen Verwalter/),
  ).toBeTruthy();
  await key("Escape");
  expect(document.activeElement).toBe(add());
});

it("draws only a part of very many fields, and finds all of them", async () => {
  const fields = Array.from({ length: 300 }, (_, n) =>
    field({ id: `f${n}`, name: `Feld ${String(n).padStart(3, "0")}` }),
  );
  render(shown({ fields, scopes: ["project"] }));
  const list = await askForField();
  expect(within(list).getAllByRole("option")).toHaveLength(50);
  await search("Feld 299");
  expect(within(list).getAllByRole("option").at(0)!.textContent).toBe(
    "Feld 299Text",
  );
});

it("opens the input of a chosen field at once, saves it and lets go of it when it is emptied", async () => {
  render(shown({ fields: [text] }));
  await pick(await askForField(), /^Freigegeben von/);
  const input = screen.getByRole("textbox", { name: "Freigegeben von" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Mira" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await settle();
  expect(sent()).toEqual([["t", ["Mira"], []]]);
  expect(value("Freigegeben von")!.textContent).toBe("Freigegeben von: Mira");
  expect(document.activeElement).toBe(value("Freigegeben von"));

  fireEvent.click(value("Freigegeben von")!);
  fireEvent.click(
    screen.getByRole("button", { name: "Von dieser Seite entfernen" }),
  );
  await settle();
  expect(sent().at(-1)).toEqual(["t", [], ["Mira"]]);
  expect(line("Freigegeben von")).toBeNull();
  expect(document.activeElement).toBe(add());
});

it("leaves nothing behind when nothing was entered", async () => {
  render(shown({ fields: [number] }));
  await pick(await askForField(), /^Etat/);
  const input = screen.getByRole("spinbutton", { name: "Etat" });
  fireEvent.change(input, { target: { value: "3" } });
  await key("Escape");
  expect(line("Etat")).toBeNull();
  expect(savePageFieldAction).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(add());
});

it("saves a choice at once and does not offer what is not in use any more", async () => {
  render(shown({ fields: [stand], values: { s: "o1" } }));
  fireEvent.click(value("Stand")!);
  const list = await screen.findByRole("listbox", { name: "Stand" });
  expect(
    within(list)
      .getAllByRole("option")
      .map(({ textContent }) => textContent),
  ).toEqual(["Offen", "Fertig", "Von dieser Seite entfernen"]);
  await pick(list, "Fertig");
  expect(sent()).toEqual([["s", ["o2"], ["o1"]]]);
  expect(value("Stand")!.textContent).toBe("Stand: Fertig");
});

it("chooses several options from one list, whatever their order", async () => {
  render(shown({ fields: [areas], values: { m: ["b"] } }));
  fireEvent.click(value("Bereiche")!);
  const list = await screen.findByRole("listbox", { name: "Bereiche" });
  await pick(list, "Verkauf");
  expect(sent()).toEqual([["m", ["a", "b"], ["b"]]]);
  expect(value("Bereiche")!.textContent).toBe("Bereiche: Lager, Verkauf");
  await pick(list, "Von dieser Seite entfernen");
  expect(sent().at(-1)).toEqual(["m", [], ["a", "b"]]);
  expect(line("Bereiche")).toBeNull();
});

it("searches for people on the server", async () => {
  const who = field({ id: "p", name: "Prüferin", type: "person" });
  render(
    shown({
      ...{ fields: [who], values: { p: "x" } },
      people: [{ id: "x", name: "Xaver" }],
    }),
  );
  await pickPerson(value("Prüferin")!, "Mira");
  expect(sent()).toEqual([["p", ["mira"], ["x"]]]);
  expect(value("Prüferin")!.textContent).toContain("Mira");
});

it("lets a value that cannot be set here only go", async () => {
  const lost = { ...number, own: false, selectable: false };
  render(shown({ fields: [lost], values: { n: 7 } }));
  expect(value("Etat")).toBeNull();
  expect(line("Etat")!.textContent).toContain(
    "7Das Feld gehört zu einem anderen Projekt.",
  );
  const menu = { name: "Von dieser Seite entfernen", hidden: true };
  await act(async () =>
    fireEvent.click(within(line("Etat")!).getByRole("menuitem", menu)),
  );
  expect(sent()).toEqual([["n", [], ["7"]]]);
  expect(line("Etat")).toBeNull();
});

it("sets the value of somebody else against the entered one", async () => {
  vi.mocked(savePageFieldAction).mockResolvedValueOnce({
    status: "refused",
    message: "Jemand hat „Etat“ inzwischen geändert.",
    current: ["9"],
  });
  const { rerender } = render(shown({ fields: [number], values: { n: 7 } }));
  fireEvent.click(value("Etat")!);
  const input = screen.getByRole("spinbutton", { name: "Etat" });
  fireEvent.change(input, { target: { value: "8" } });
  // What comes meanwhile does not become the basis of what is entered.
  rerender(shown({ fields: [number], values: { n: 9 } }, { version: 4 }));
  fireEvent.submit(input.closest("form")!);
  await settle();
  expect(sent()).toEqual([["n", ["8"], ["7"]]]);
  expect(screen.getByRole("alert").textContent).toContain("Jemand hat");
  expect(
    screen.getByRole("region", { name: "Aktueller Stand" }).textContent,
  ).toContain("9");
  fireEvent.click(
    screen.getByRole("button", { name: "Deine Eingabe übernehmen" }),
  );
  await settle();
  expect(sent().at(-1)).toEqual(["n", ["8"], ["9"]]);
});

it("follows what others change", () => {
  const { rerender } = render(shown({ fields: [text], values: { t: "Alt" } }));
  rerender(shown({ fields: [text], values: { t: "Neu" } }, { version: 4 }));
  expect(value("Freigegeben von")!.textContent).toContain("Neu");
  rerender(shown({ fields: [text] }, { version: 5 }));
  expect(line("Freigegeben von")).toBeNull();
});

it("defines a new field with what was searched for, and opens it on the page", async () => {
  render(shown({ fields: [text], scopes: ["project", "workspace"] }));
  const list = await askForField();
  await search("Reifegrad");
  await pick(list, "Neues Feld „Reifegrad“");
  const sheet = within(screen.getByRole("dialog", { name: "Neues Feld" }));
  expect(sheet.getByLabelText<HTMLInputElement>("Name").value).toBe(
    "Reifegrad",
  );
  expect(sheet.queryByLabelText(/Optionen/)).toBeNull();
  fireEvent.change(selectOf(sheet.getByRole("combobox", { name: /^Typ/ })), {
    target: { value: "single_select" },
  });
  for (const name of ["Entwurf", "Gültig"]) {
    const input = sheet.getByLabelText("Werte");
    fireEvent.change(input, { target: { value: name } });
    fireEvent.keyDown(input, { key: "Enter" });
    await settle();
  }
  fireEvent.change(
    selectOf(sheet.getByRole("combobox", { name: /^Gilt für/ })),
    { target: { value: "workspace" } },
  );
  vi.mocked(createPageFieldAction).mockResolvedValueOnce({
    status: "refused",
    message: "Dafür fehlt dir die Berechtigung.",
  });
  const send = async () => {
    fireEvent.click(sheet.getByRole("button", { name: "Anlegen" }));
    await settle();
  };
  await send();
  expect(sheet.getByRole("alert").textContent).toContain("Berechtigung");
  vi.mocked(createPageFieldAction).mockResolvedValueOnce({
    status: "created",
    field: field({
      ...{ id: "new", name: "Reifegrad", type: "single_select" },
      options: [option("e", "Entwurf"), option("g", "Gültig")],
    }),
  });
  await send();
  expect(createPageFieldAction).toHaveBeenLastCalledWith({
    place: { kind: "project", id: "r" },
    pageId: "page",
    name: "Reifegrad",
    type: "single_select",
    options: [
      { name: "Entwurf", color: "red", icon: null },
      { name: "Gültig", color: "orange", icon: null },
    ],
    scope: "workspace",
  });
  expect(screen.queryByRole("dialog", { name: "Neues Feld" })).toBeNull();
  await pick(
    await screen.findByRole("listbox", { name: "Reifegrad" }),
    "Gültig",
  );
  expect(sent()).toEqual([["new", ["g"], []]]);
});

it("gives a new text field the focus after its sheet has closed", async () => {
  render(shown({ scopes: ["workspace"] }));
  await pick(await askForField(), "Neues Feld");
  const sheet = within(screen.getByRole("dialog", { name: "Neues Feld" }));
  expect(
    sheet.getByText("Das Feld gilt für den ganzen Workspace."),
  ).toBeTruthy();
  fireEvent.change(sheet.getByLabelText("Name"), {
    target: { value: "Quelle" },
  });
  vi.mocked(createPageFieldAction).mockResolvedValueOnce({
    status: "created",
    field: field({ id: "q", name: "Quelle" }),
  });
  fireEvent.click(sheet.getByRole("button", { name: "Anlegen" }));
  await settle();
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Quelle" }),
  );
});
