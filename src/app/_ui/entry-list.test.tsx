// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntryList } from "./entry-list";
import { toEntryRows } from "./linking-entries";
import { loadLinkingEntriesAction } from "./linking-entry-actions";

vi.mock("./linking-entry-actions", () => ({
  loadLinkingEntriesAction: vi.fn(),
}));

afterEach(cleanup);

const entry = (
  id: string,
  field = "f",
  name: string | null = `Wein ${id}`,
) => ({
  id,
  name,
  table: { id: "t", name: "Weine" },
  base: { id: "b", name: "Keller" },
  field: { id: field, name: `Feld ${field}` },
});
const show = (items: ReturnType<typeof entry>[], hidden = 0, more = false) =>
  render(
    <EntryList
      workspaceId="w"
      kind="task"
      id="x"
      first={toEntryRows({
        items,
        hidden,
        next: more ? { fieldId: "f", entryId: items.at(-1)!.id } : null,
      })}
      hidden={hidden}
    />,
  );

describe("EntryList", () => {
  it("leads to each entry and names the field only among several", () => {
    show([entry("1", "f", null)]);
    const link = screen.getByRole("link", { name: "Ohne Namen" });
    expect(link.getAttribute("href")).toBe(
      "/workspaces/w/bases/b/tabellen/t?eintrag=1",
    );
    expect(screen.getByText("Weine in Keller")).toBeTruthy();
    cleanup();
    show([entry("1"), entry("1", "g")]);
    expect(screen.getByText("Weine in Keller, Feld „Feld g“")).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("tells only the number of the hidden ones", () => {
    show([], 2);
    expect(screen.getByText("Keine Berechtigung: 2 Verweise")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows nothing without any", () => {
    expect(show([]).container.innerHTML).toBe("");
  });

  it("loads the next page on demand", async () => {
    vi.mocked(loadLinkingEntriesAction).mockResolvedValue(
      toEntryRows({ items: [entry("2")], hidden: 0, next: null }),
    );
    show([entry("1")], 0, true);
    fireEvent.click(screen.getByRole("button", { name: "Weitere anzeigen" }));
    expect(await screen.findByRole("link", { name: "Wein 2" })).toBeTruthy();
    expect(loadLinkingEntriesAction).toHaveBeenCalledWith("task", "x", "f:1");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
