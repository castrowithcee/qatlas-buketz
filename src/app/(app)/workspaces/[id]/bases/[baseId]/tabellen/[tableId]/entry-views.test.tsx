// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { EntryViews } from "./entry-views";
import { fieldOf } from "./test-table";
import type { EntryField } from "./types";
import { shownDisplay, type AskedView } from "./view-options";

const router = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const name = fieldOf("text", { id: "name", name: "Name" });
const kind = fieldOf("single_select", { id: "kind", name: "Art" });
const who = fieldOf("person", { id: "who", name: "Einkauf" });
const photo = fieldOf("file", { id: "photo", name: "Etikett" });
const act = vi.fn(async () => ({ ok: true as const, message: "Gespeichert." }));

function show(
  fields: EntryField[],
  presentation: AskedView["presentation"],
  options = {},
) {
  const all = { ...baseViewOptionsSchema.parse({}), ...options };
  render(
    <EntryViews
      path="/t"
      act={act}
      options={shownDisplay({ options: all, presentation }, fields)}
      items={[]}
      unavailable={false}
      canShare
      fields={fields}
      people={[]}
      managed={null}
    />,
  );
}
const item = (label: string) =>
  [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")].find(
    (one) => one.textContent === label,
  )!;
const heading = (label: string) =>
  screen.queryByRole("group", { name: label, hidden: true });

describe("the display of a board", () => {
  it("offers the fields for its columns, and an image or none", () => {
    show([name, kind, who, photo], "board", { group: { fieldId: "kind" } });
    expect(heading("Gruppieren nach")).toBeNull();
    expect(heading("Reihenfolge der Spalten")).toBeTruthy();
    expect(heading("Spalten nach")!.textContent).toBe("Spalten nachArtEinkauf");
    expect(item("Kein Bild").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(heading("Bild aus")!.querySelectorAll("button")[1]!);
    expect(router.replace).toHaveBeenLastCalledWith(
      "/t?darstellung=kanban&gruppe=kind&bild=photo",
      { scroll: false },
    );
    fireEvent.click(heading("Spalten nach")!.querySelectorAll("button")[1]!);
    expect(router.replace.mock.lastCall![0]).toContain("gruppe=who");
  });

  it("is saved as a view, and only shown where it lacks a field", () => {
    show([name, kind], "table");
    fireEvent.click(item("Kanban"));
    expect(act).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ intent: "create", presentation: "board" }),
    );
    cleanup();
    act.mockClear();
    show([name], "table");
    fireEvent.click(item("Kanban"));
    expect(act).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      "/t?darstellung=kanban",
      { scroll: false },
    );
    cleanup();
    show([name], "board");
    expect(screen.getByRole("link", { name: "Verwerfen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /speichern/i })).toBeNull();
  });
});
