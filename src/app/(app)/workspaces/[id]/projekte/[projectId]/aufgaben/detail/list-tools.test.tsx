// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { ManagedList } from "../../../../kataloge/list-sheet";
import type { Control } from "../values";
import { ValueList } from "./value-list";

vi.mock("../../../../kataloge/actions", () => ({
  createCatalogEntryAction: vi.fn(),
  changeCatalogEntryAction: vi.fn(),
  deleteCatalogEntryAction: vi.fn(),
  editForProjectAction: vi.fn(),
}));
vi.mock("../actions", () => ({ saveValueAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
});
afterEach(cleanup);

const controls: Control[] = [
  {
    ...{ name: "status", label: "Status", kind: "choice", required: true },
    choices: [{ id: "open", name: "Offen" }],
  },
  {
    ...{ name: "type", label: "Typ", kind: "choice" },
    choices: [{ id: "bug", name: "Fehler" }],
  },
];
const list: ManagedList = {
  ...{ catalog: "statuses", id: "l", isOwn: true, all: false },
  project: { id: "p", name: "Umbau" },
  entries: [
    { id: "open", name: "Offen", active: true, version: 1, category: "open" },
    { id: "old", name: "Alt", active: false, version: 1, category: "open" },
  ],
};
const show = (lists?: Parameters<typeof ValueList>[0]["lists"]) =>
  render(
    <ValueList
      task={{
        ...{ accountId: "a", workspaceId: "w", projectId: "p", taskId: "t" },
        ...{ version: 1, values: { status: ["open"], type: ["bug"] } },
      }}
      controls={controls}
      statuses={[]}
      timeZones={[]}
      lists={lists}
    />,
  );
const menus = () =>
  screen
    .queryAllByRole("button", { name: /^Aktionen für/ })
    .map((button) => button.getAttribute("aria-label"));

it("has no menu at a list that the actor may not change", () => {
  show();
  expect(menus()).toEqual([]);
  cleanup();
  show({ status: list });
  expect(menus()).toEqual(["Aktionen für Status"]);
});

it.each([
  ["Hinzufügen", 1],
  ["Status bearbeiten", 0],
])("opens the entries of the list with %s", (entry, rows) => {
  show({ status: list });
  fireEvent.click(screen.getByRole("menuitem", { name: entry }));
  const sheet = screen.getByRole("dialog", { name: "Status bearbeiten" });
  expect(sheet.textContent).toContain("Alt");
  expect(
    screen.queryAllByRole("textbox", { name: "Name des neuen Eintrags" }),
  ).toHaveLength(rows);
});
