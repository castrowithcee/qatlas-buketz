// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { TableFrame } from "@/app/_ui/table-frame";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { EntryViews } from "./entry-views";
import type { ShownField } from "./felder/types";
import { fieldOf } from "./test-table";
import { readAddress, shownDisplay } from "./view-options";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));
const actions = vi.hoisted(() => ({
  createBaseFieldAction: vi.fn(),
  changeBaseFieldAction: vi.fn(),
  createBaseOptionAction: vi.fn(),
  changeBaseOptionAction: vi.fn(),
}));
vi.mock("../../../field-actions", () => actions);

beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  for (const one of [...Object.values(actions), router.replace])
    one.mockReset();
});
afterEach(cleanup);

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const fields = [
  fieldOf("text", { id: id(1), name: "Name" }),
  fieldOf("number", { id: id(2), name: "Preis", description: "Brutto" }),
  fieldOf("text", { id: id(3), name: "Ort" }),
];
const place = { workspaceId: "w", baseId: "b", tableId: "t" };
const bar = (chosen: string[] | null, manages = true) => (
  <EntryViews
    path="/t"
    act={vi.fn()}
    fields={fields}
    baseId="b"
    people={[]}
    managed={
      manages
        ? {
            place,
            people: [],
            fields: fields.map((field) => ({
              ...field,
              version: 3,
              detail: null,
              options: [],
              type: field.type as ShownField["type"],
            })),
          }
        : null
    }
    options={shownDisplay(
      { options: baseViewOptionsSchema.parse({ fields: chosen }) },
      fields,
    )}
    items={[]}
    unavailable={false}
    canShare
  >
    <TableFrame
      label="Einträge"
      name={{ id: id(1), title: "Name", width: 200 }}
      columns={fields
        .slice(1)
        .map((field) => ({ id: field.id, title: field.name, width: 100 }))}
    >
      <tbody />
    </TableFrame>
  </EntryViews>
);
const menu = (name: string) =>
  within(
    screen
      .getByRole("table")
      .querySelector<HTMLElement>(`[aria-label="${name}"][role=menu]`)!,
  );
const items = (column: string) =>
  menu(`Spalte ${column}`)
    .getAllByRole("menuitem", { hidden: true })
    .map((item) => item.textContent);
/** What the last choice put into the address. */
const chosen = () =>
  readAddress(
    new URLSearchParams(String(router.replace.mock.lastCall![0]).split("?")[1]),
  ).options;
const sent = (action: keyof typeof actions) =>
  Object.fromEntries(actions[action].mock.lastCall![1] as FormData);

it("offers fields beside a column only to who may add them, and none before the name", () => {
  const view = render(bar(null));
  expect(items("Preis")).toEqual([
    "Danach filtern",
    "Feld links einfügen",
    "Feld rechts einfügen",
    "Nach links schieben",
    "Nach rechts schieben",
    "Ausblenden",
    "Feld bearbeiten",
    "Beschreibung ändern",
    "Feld löschen",
  ]);
  expect(items("Name")).toEqual([
    "Danach filtern",
    "Feld rechts einfügen",
    "Feld bearbeiten",
    "Beschreibung ändern",
  ]);
  view.rerender(bar(null, false));
  expect(items("Name")).toEqual(["Danach filtern"]);
  expect(items("Preis")).not.toContain("Feld links einfügen");
});

it("puts a new field at the chosen place of the table and of the view", async () => {
  render(bar([id(3), id(2)]));
  actions.createBaseFieldAction.mockResolvedValue({
    tone: "info",
    message: "",
    fieldId: id(4),
  });
  fireEvent.click(menu("Spalte Preis").getByText("Feld links einfügen"));
  const sheet = screen.getByRole("dialog", { name: "Feld anlegen" });
  fireEvent.change(within(sheet).getByRole("textbox", { name: "Name" }), {
    target: { value: "Rabatt" },
  });
  fireEvent.submit(sheet.querySelector("form")!);
  await waitFor(() => expect(router.replace).toHaveBeenCalled());
  // Behind the one that stands before it in the table.
  expect(sent("createBaseFieldAction")).toMatchObject({
    ...place,
    name: "Rabatt",
    after: id(1),
  });
  expect(chosen().fields).toEqual([id(3), id(4), id(2)]);
  expect(screen.queryByRole("dialog", { name: "Feld anlegen" })).toBeNull();
});

it("changes a description in the form of the field", async () => {
  render(bar(null));
  actions.changeBaseFieldAction.mockResolvedValue(null);
  fireEvent.click(menu("Spalte Preis").getByText("Beschreibung ändern"));
  const sheet = screen.getByRole("dialog", { name: "Feld Preis" });
  const text = within(sheet).getByRole("textbox", { name: "Beschreibung" });
  expect(document.activeElement).toBe(text);
  fireEvent.change(text, { target: { value: "Netto" } });
  fireEvent.submit(sheet.querySelector("form")!);
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Feld Preis" })).toBeNull(),
  );
  expect(sent("changeBaseFieldAction")).toEqual({
    ...place,
    fieldId: id(2),
    command: "save",
    version: "3",
    description: "Netto",
  });
});

it("leads from a heading to the comparison and value of its field", () => {
  render(bar(null));
  fireEvent.click(menu("Spalte Ort").getByText("Danach filtern"));
  const heading = screen.getByRole("columnheader", { name: "Ort" });
  fireEvent.click(within(heading).getByText("ist nicht leer"));
  expect(chosen().filter.conditions).toEqual([
    { fieldId: id(3), comparison: "ne", values: [null] },
  ]);
});
