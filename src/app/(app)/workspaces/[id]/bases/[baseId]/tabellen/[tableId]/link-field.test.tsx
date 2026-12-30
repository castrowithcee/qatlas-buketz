// @vitest-environment happy-dom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { BaseEntry } from "@/lib/bases";
import { goTo, resetAddress } from "./test-address";
import { answerFetch, entryOf, fieldOf, resetHeld, table } from "./test-table";

function found(text: string) {
  const element = document.querySelector<HTMLElement>(`[data-tip="${text}"]`);
  if (!element) throw new Error(`No ${text}`);
  return element;
}

const server = vi.hoisted(() => ({
  load: vi.fn(),
  search: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
}));
vi.mock("./link-actions", () => ({
  loadLinksAction: server.load,
  searchLinksAction: server.search,
  createLinkTargetAction: server.create,
  saveLinksAction: server.save,
}));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: vi.fn(),
  createEntryAction: vi.fn(),
}));
vi.mock("next/navigation", () => import("./test-address"));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: () => ({ refreshed() {}, stop() {} }),
}));
configure({ asyncUtilTimeout: 10_000 });

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});

const all = new Map<string, string>();
let linked: string[] = [];
let rules = { multiple: true, hidden: 0, closed: false };
const target = (id: string) => ({ id, name: all.get(id)!, href: `/to/${id}` });
const entry = (): BaseEntry =>
  entryOf("e", linked.length ? { link: linked } : {}, {
    links: {
      link: { targets: linked.map(target), hidden: rules.hidden },
    },
    version: 1,
  });

beforeEach(() => {
  resetHeld();
  resetAddress();
  vi.stubGlobal("fetch", answerFetch);
  all.clear();
  for (const [id, name] of [
    ["a", "Ahr"],
    ["b", "Baden"],
    ["c", "Mosel"],
  ]) {
    all.set(id!, name!);
  }
  linked = ["a"];
  rules = { multiple: true, hidden: 0, closed: false };
  server.load.mockImplementation(async () => ({
    status: "ok",
    kind: "entry",
    ...rules,
    targets: linked.map(target),
  }));
  server.search.mockImplementation(async (_at, query: string) => ({
    status: "ok",
    hits: [...all]
      .filter(([, name]) => name.toLowerCase().includes(query.toLowerCase()))
      .map(([id, name]) => ({ id, name })),
    more: false,
    create: { allowed: true },
  }));
  server.save.mockImplementation(async (_at, _entry, ids: string[]) => {
    linked = ids;
    return { status: "saved", entry: entry() };
  });
  server.create.mockImplementation(async (_at, name: string) => {
    all.set("new", name);
    return { status: "created", id: "new", name };
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function open() {
  render(table([fieldOf("link")], [entry()]));
  fireEvent.click(await waitFor(() => found("F-link ändern")));
  const dialog = await screen.findByRole("dialog", { name: "F-link" });
  const search = within(dialog).getByRole("combobox");
  await within(dialog).findByRole("option", { name: "Mosel" });
  return { dialog, search };
}
const chosen = (dialog: HTMLElement) =>
  within(dialog)
    .queryAllByRole("option", { selected: true })
    .map((option) => option.textContent);
const press = (element: HTMLElement, key: string) =>
  fireEvent.keyDown(element, { key });
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

it("chooses and releases several with the keys, sending what was seen", async () => {
  const { dialog, search } = await open();
  expect(document.activeElement).toBe(search);
  expect(chosen(dialog)).toEqual(["Ahr"]);
  type(search, "mos");
  await within(dialog).findByRole("option", { name: "Mosel" });
  await vi.waitFor(() =>
    expect(search.getAttribute("aria-activedescendant")).toBe(
      within(dialog).getByRole("option", { name: "Mosel" }).id,
    ),
  );
  press(search, "Enter");
  await vi.waitFor(() => expect(chosen(dialog)).toContain("Mosel"));
  expect(server.save.mock.lastCall!.slice(2, 4)).toEqual([["a", "c"], ["a"]]);
  press(search, "Enter");
  await vi.waitFor(() => expect(chosen(dialog)).not.toContain("Mosel"));
  press(search, "Escape");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("replaces the one target and closes", async () => {
  rules.multiple = false;
  const { dialog } = await open();
  fireEvent.click(within(dialog).getByRole("option", { name: "Baden" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(server.save.mock.lastCall![2]).toEqual(["b"]);
});

it("offers to create only what nothing is called, and links it", async () => {
  const { dialog, search } = await open();
  type(search, "baden");
  await within(dialog).findByRole("option", { name: "Baden" });
  expect(within(dialog).queryByRole("option", { name: /anlegen/ })).toBeNull();
  type(search, "Pfalz");
  fireEvent.click(
    await within(dialog).findByRole("option", { name: "„Pfalz“ anlegen" }),
  );
  await within(dialog).findByRole("option", { name: "Pfalz", selected: true });
  expect(server.save.mock.lastCall![2]).toEqual(["a", "new"]);
});

it("says why an entry cannot be created here", async () => {
  server.search.mockImplementation(async () => ({
    status: "ok",
    hits: [{ id: "c", name: "Mosel" }],
    more: true,
    create: { allowed: false, reason: "Pflichtfelder." },
  }));
  const { dialog, search } = await open();
  type(search, "x");
  await within(dialog).findByText(/„x“ lässt sich hier nicht anlegen/);
  expect(within(dialog).getByText(/weitere Treffer/)).toBeTruthy();
});

it("keeps the choice and tells why a target is refused", async () => {
  server.save.mockImplementation(async () => ({
    status: "refused",
    message: "„Baden“ ist schon mit „Riesling“ verknüpft.",
  }));
  const { dialog } = await open();
  fireEvent.click(within(dialog).getByRole("option", { name: "Baden" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "schon mit „Riesling“",
  );
  expect(chosen(dialog)).toEqual(["Ahr"]);
});

it("counts what is hidden, and offers nothing where the target is", async () => {
  rules = { multiple: true, hidden: 2, closed: true };
  linked = [];
  render(table([fieldOf("link")], [entry()]));
  fireEvent.click(await waitFor(() => found("F-link ändern")));
  const dialog = await screen.findByRole("dialog", { name: "F-link" });
  await within(dialog).findByText("Keine Berechtigung: 2 Verknüpfungen");
  expect(within(dialog).queryByRole("combobox")).toBeNull();
  expect(server.search).not.toHaveBeenCalled();
});

it("shows all of 200 links and sends only a change", async () => {
  linked = Array.from({ length: 200 }, (_, n) => {
    all.set(`t${n}`, `Ziel ${n}`);
    return `t${n}`;
  });
  const { dialog } = await open();
  expect(chosen(dialog)).toHaveLength(200);
  expect(server.save).not.toHaveBeenCalled();
});

it("opens with what is typed in the cell", async () => {
  render(table([fieldOf("link")], [entry()]));
  press(await waitFor(() => found("F-link ändern")), "B");
  const dialog = await screen.findByRole("dialog", { name: "F-link" });
  expect((within(dialog).getByRole("combobox") as HTMLInputElement).value).toBe(
    "B",
  );
});

it("leads from the entry to each target, for readers without a way to change", async () => {
  goTo("/tabelle?eintrag=e");
  render(
    table([fieldOf("link")], [entry()], { canEdit: false, entry: entry() }),
  );
  const link = await screen.findByRole("link", { name: "Ahr" });
  expect(link.getAttribute("href")).toBe("/to/a");
  expect(screen.queryByRole("button", { name: "F-link ändern" })).toBeNull();
});
