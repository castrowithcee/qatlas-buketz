// @vitest-environment happy-dom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { BaseEntry } from "@/lib/bases";
import type { BaseEntryFile } from "@/lib/bases/entry";
import { resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";

const server = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../../entry-actions", () => ({
  saveEntryValueAction: server.save,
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
beforeEach(() => {
  resetHeld();
  resetAddress();
  vi.stubGlobal("fetch", (address: string) =>
    address.startsWith("/api/v1/search")
      ? Promise.resolve(Response.json({ data: [], nextCursor: null }))
      : answerFetch(address),
  );
});
afterEach(() => {
  cleanup();
  server.save.mockReset();
  vi.unstubAllGlobals();
});

const fileOf = (
  name: string,
  more: Partial<BaseEntryFile> = {},
): BaseEntryFile => ({
  id: name,
  name,
  contentType: "image/png",
  size: 2048,
  version: 1,
  scanStatus: "clean",
  ...more,
});
const entry = (
  files: BaseEntryFile[],
  more: { hidden?: number; unavailable?: number } = {},
): BaseEntry =>
  entryOf(
    "e",
    { file: files.map(({ id }) => id) },
    { files: { file: { files, hidden: 0, unavailable: 0, ...more } } },
  );
const show = (one: BaseEntry, canEdit = true) =>
  render(table([fieldOf("file")], [one], { canEdit }));
const cell = () => document.querySelector<HTMLElement>('[data-cell="e:file"]')!;
const dialog = () => screen.getByRole("dialog", { name: "Dateien" });

it.each<[string, Partial<BaseEntryFile>, boolean]>([
  ["a clean image", {}, true],
  ["an unscanned image", { scanStatus: "unscanned" }, true],
  ["a pending image", { scanStatus: "pending" }, false],
  ["a blocked image", { scanStatus: "blocked" }, false],
  ["a PDF", { contentType: "application/pdf" }, false],
  ["an SVG", { contentType: "image/svg+xml" }, false],
])("shows %s in its cell", (_case, more, isPicture) => {
  show(entry([fileOf("plan", more)]));
  const image = cell().querySelector("img");
  if (!isPicture) {
    expect(image).toBeNull();
    expect(cell().textContent).toBe("plan");
    return;
  }
  expect(image!.getAttribute("src")).toBe(
    "/api/v1/files/plan/content?disposition=inline&purpose=thumbnail#v1",
  );
  expect(image!.getAttribute("loading")).toBe("lazy");
  expect(image!.alt).toBe("plan");
  // It did not load, so the name takes its place.
  fireEvent.error(image!);
  expect(cell().querySelector("img")).toBeNull();
  expect(cell().textContent).toBe("plan");
});

it("counts further files and tells of those that are not shown", () => {
  show(entry([fileOf("a"), fileOf("b")], { hidden: 2, unavailable: 1 }));
  expect(cell().textContent).toBe(
    "+1und 1 weitereKeine BerechtigungNicht verfügbar",
  );
  fireEvent.click(cell());
  expect(dialog().textContent).toContain("Weitere Dateien: Keine Berechtigung");
  expect(dialog().textContent).toContain("Nicht verfügbar: 1 Datei");
});

it.each([
  ["a reader or an archived base", false],
  ["whoever may edit", true],
])("opens the window for %s", (_case, canEdit) => {
  show(entry([fileOf("a")]), canEdit);
  fireEvent.click(cell());
  const link = within(dialog()).getByRole("link", { name: "a" });
  expect(link.getAttribute("href")).toBe("/workspaces/w/dateien/a");
  for (const name of ["Entfernen: „a“", "Neue Datei hochladen"]) {
    expect(screen.queryByRole("button", { name }) !== null).toBe(canEdit);
  }
});

it("removes a file and takes that back", async () => {
  const files = [fileOf("a"), fileOf("b")];
  show(entry(files));
  fireEvent.click(cell());
  const answer = (left: BaseEntryFile[], version: number) => {
    const next = { ...entry(left), version };
    held.entries = [next];
    return { status: "saved", value: {}, version, entry: next };
  };
  server.save.mockImplementationOnce(async () => answer([files[1]!], 2));
  fireEvent.click(screen.getByRole("button", { name: "Entfernen: „a“" }));
  const undo = await screen.findByRole("button", { name: "Rückgängig" });
  const sent = () => {
    const form = server.save.mock.lastCall![1] as FormData;
    return [form.get("value"), form.get("base")].map(
      (text) => JSON.parse(String(text)).file,
    );
  };
  expect(sent()).toEqual([["b"], ["a", "b"]]);
  expect(within(dialog()).queryByRole("link", { name: "a" })).toBeNull();
  server.save.mockImplementationOnce(async () => answer(files, 3));
  fireEvent.click(undo);
  await within(dialog()).findByRole("link", { name: "a" });
  expect(sent()).toEqual([["a", "b"], ["b"]]);
});

it("says why the files stay as they are", async () => {
  show(entry([fileOf("a")]));
  fireEvent.click(cell());
  server.save.mockResolvedValueOnce({
    status: "refused",
    message: "",
    current: { file: [] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Entfernen: „a“" }));
  await screen.findByText(/inzwischen geändert/);
});
