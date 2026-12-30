// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { savePageLabelsAction } from "./page-label-actions";
import { PageProperties } from "./page-properties";
import { PROPERTY_ASKED } from "./property-ask";
import { dropUnsent } from "./use-save";

vi.mock("./page-field-actions", () => ({
  savePageFieldAction: vi.fn(),
  createPageFieldAction: vi.fn(),
}));
vi.mock("./page-label-actions", () => ({ savePageLabelsAction: vi.fn() }));
vi.mock("./page-review-actions", () => ({
  setPageReviewAction: vi.fn(),
  checkPageReviewAction: vi.fn(),
}));
vi.mock("./page-tree-store", () => ({ reloadPlace: vi.fn() }));

const place = { kind: "project" as const, id: "r" };
const shop = { id: "s", name: "Shop", color: "red" as const };
const plan = { id: "p", name: "Planung", color: "blue" as const };
const old = { id: "o", name: "Alt", color: "gray" as const, active: false };
const on = <T,>(label: T) => ({ ...label, active: true });

type Shown = Partial<Parameters<typeof PageProperties>[0]>;
const properties = (more: Shown) => (
  <PageProperties
    canChange
    custom={{ fields: [], values: {}, people: [], scopes: [] }}
    accountId="a"
    place={place}
    pageId="page"
    version={3}
    labels={[]}
    offered={[plan, shop]}
    review={null}
    {...more}
  />
);
const add = () => screen.getByRole("button", { name: "Eigenschaft" });
const value = () => document.querySelector('[data-tip="Etiketten ändern"]');
const list = () => screen.findByRole("listbox", { name: "Etiketten" });
const pick = async (name: string) => {
  const option = within(await list()).getByRole("option", { name });
  await act(async () => void fireEvent.click(option));
};
const addLabels = () =>
  act(async () =>
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Etiketten", hidden: true }),
    ),
  );
const escape = () =>
  act(
    async () =>
      void fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
  );

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  let version = 3;
  vi.mocked(savePageLabelsAction).mockReset();
  vi.mocked(savePageLabelsAction).mockImplementation(async ({ labels }) => ({
    status: "saved",
    value: labels,
    version: ++version,
  }));
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

it("offers only the way to add something to a page without properties", () => {
  render(properties({}));
  expect(add()).toBeTruthy();
  expect(value()).toBeNull();
  expect(document.querySelector("[data-property]")).toBeNull();
});

it("shows readers the labels as ways to the search, and nothing without any", () => {
  const { container } = render(
    properties({ canChange: false, labels: [on(plan), old] }),
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(
    screen
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Planung", "/suche?art=seiten&etikett=p"],
    ["Alt (deaktiviert)", "/suche?art=seiten&etikett=o"],
  ]);
  cleanup();
  render(properties({ canChange: false }), { container });
  expect(container.firstElementChild!.childElementCount).toBe(0);
});

it("sets several labels from one list, each at once, and gives the focus back", async () => {
  render(properties({}));
  await addLabels();
  expect(value()!.textContent).toBe("Etiketten: Keine");
  await pick("Shop");
  await pick("Planung");
  expect(
    vi
      .mocked(savePageLabelsAction)
      .mock.calls.map(([{ labels, base }]) => [labels, base]),
  ).toEqual([
    [["s"], []],
    [["p", "s"], ["s"]],
  ]);
  await escape();
  expect(screen.queryByRole("listbox")).toBeNull();
  // In the order of the catalog.
  expect(value()!.textContent).toBe("Etiketten: Planung, Shop");
  expect(document.activeElement).toBe(value());
});

it("goes away with the last label, and hands the focus on", async () => {
  render(properties({ labels: [old] }));
  fireEvent.click(value()!);
  await pick("Alt (deaktiviert)");
  expect(value()!.textContent).toBe("Etiketten: Keine");
  await escape();
  expect(value()).toBeNull();
  expect(document.activeElement).toBe(add());
});

it("is asked for by the menu of the page only where it can be changed", () => {
  const { rerender } = render(properties({}));
  const pressed = vi.fn();
  add().addEventListener("click", pressed);
  window.dispatchEvent(new Event(PROPERTY_ASKED));
  expect(pressed).toHaveBeenCalledOnce();
  rerender(properties({ canChange: false }));
  window.dispatchEvent(new Event(PROPERTY_ASKED));
  expect(pressed).toHaveBeenCalledOnce();
});

it("closes the list when the page can no longer be changed", async () => {
  const { rerender } = render(properties({ labels: [on(shop)] }));
  fireEvent.click(value()!);
  await list();
  rerender(properties({ labels: [on(shop)], canChange: false }));
  expect(screen.queryByRole("listbox")).toBeNull();
  rerender(properties({ labels: [on(shop)] }));
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("sets the labels of somebody else against the chosen ones", async () => {
  vi.mocked(savePageLabelsAction).mockResolvedValueOnce({
    status: "refused",
    message: "Jemand hat inzwischen andere Etiketten gesetzt.",
    current: ["p", "x"],
  });
  render(properties({}));
  await addLabels();
  await pick("Shop");
  await escape();
  expect(screen.getByRole("alert").textContent).toContain("Jemand hat");
  expect(
    screen.getByRole("region", { name: "Aktueller Stand" }).textContent,
  ).toContain("Planung, Unbekannt");
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Deine Eingabe übernehmen" }),
    ),
  );
  expect(savePageLabelsAction).toHaveBeenLastCalledWith(
    expect.objectContaining({ labels: ["s"], base: ["p", "x"] }),
  );
  expect(value()!.textContent).toBe("Etiketten: Shop");
});

it("follows what others change", () => {
  const { rerender } = render(properties({ labels: [on(shop)] }));
  rerender(properties({ labels: [on(plan)], version: 4 }));
  expect(value()!.textContent).toBe("Etiketten: Planung");
  rerender(properties({ version: 5 }));
  expect(value()).toBeNull();
});
