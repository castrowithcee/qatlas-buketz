// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Menu } from "./menu";
import { Sheet } from "./sheet";

// happy-dom has no popover API. Opening and the top layer are the browser's part.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const items = [
  { id: "a", label: "Umbenennen" },
  { id: "b", label: "Gesperrt", disabled: true },
  { id: "c", label: "Löschen" },
];
const item = (name: string) => screen.getByRole("menuitem", { name });
const trigger = () => screen.getByRole("button", { name: "Aktionen" });

describe("Menu", () => {
  it("is wired to its popover", () => {
    render(<Menu label="Aktionen" items={items} onSelect={() => {}} />);
    const menu = screen.getByRole("menu", { name: "Aktionen" });
    expect(menu.getAttribute("popover")).toBe("auto");
    expect(trigger().getAttribute("popovertarget")).toBe(menu.id);
  });

  it("moves with the arrows, closes with Escape and gives the focus back", () => {
    const hide = vi.spyOn(HTMLElement.prototype, "hidePopover");
    const onClose = vi.fn();
    render(
      <Sheet title="Blatt" onClose={onClose}>
        <Menu label="Aktionen" items={items} onSelect={() => {}} />
      </Sheet>,
    );
    item("Umbenennen").focus();
    fireEvent.keyDown(item("Umbenennen"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Löschen"));
    fireEvent.keyDown(item("Löschen"), { key: "Escape" });
    expect(hide).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trigger());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("leaves Escape in its search to the input method while it composes", () => {
    const hide = vi.spyOn(HTMLElement.prototype, "hidePopover");
    const onClose = vi.fn();
    const choices = Array.from({ length: 10 }, (_, at) => ({
      id: `${at}`,
      label: `Wahl ${at}`,
    }));
    render(
      <Sheet title="Blatt" onClose={onClose}>
        <Menu
          label="Aktionen"
          items={choices}
          value="0"
          searchable
          onSelect={() => {}}
        />
      </Sheet>,
    );
    const search = screen.getByRole("searchbox");
    fireEvent.keyDown(search, { key: "Escape", isComposing: true });
    expect(hide).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(hide).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("selects an item and gives the focus back", () => {
    const onSelect = vi.fn();
    render(<Menu label="Aktionen" items={items} onSelect={onSelect} />);
    fireEvent.click(item("Löschen"));
    expect(onSelect).toHaveBeenCalledWith("c");
    expect(document.activeElement).toBe(trigger());
  });

  it("separates, heads and marks items, and steps over what is no item", () => {
    render(
      <Menu
        label="Aktionen"
        items={[
          { id: "a", label: "Öffnen" },
          { id: "b", label: "Offen", group: "Status", separated: true },
          { id: "c", label: "Erledigt", group: "Status" },
          { id: "d", label: "Löschen", danger: true, separated: true },
        ]}
        onSelect={() => {}}
      />,
    );
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    const group = screen.getByRole("group", { name: "Status" });
    expect(group.querySelectorAll("button")).toHaveLength(2);
    expect(item("Löschen").className).toContain("text-negative");
    item("Öffnen").focus();
    for (const name of ["Offen", "Erledigt", "Löschen"]) {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(item(name));
    }
  });

  it("stays open for an item that keeps it", () => {
    const hide = vi.spyOn(HTMLElement.prototype, "hidePopover");
    const onSelect = vi.fn();
    render(
      <Menu
        label="Aktionen"
        items={[
          { id: "a", label: "Rot", checked: false, toggle: true, keep: true },
        ]}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Rot" }));
    expect(onSelect).toHaveBeenCalledWith("a");
    expect(hide).not.toHaveBeenCalled();
  });

  it("is searched from nine choices on, accents aside, and Enter takes the first", () => {
    const onSelect = vi.fn();
    const choices = ["Offen", "Geprüft", ..."ABCDEFG"].map((name) => ({
      id: name,
      label: name,
    }));
    const { rerender } = render(
      <Menu
        label="Aktionen"
        items={choices.slice(1)}
        value="A"
        searchable
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByRole("searchbox")).toBeNull();
    rerender(
      <Menu
        label="Aktionen"
        items={choices}
        value="A"
        searchable
        onSelect={onSelect}
      />,
    );
    const search = screen.getByRole("searchbox");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "gepruf" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("Geprüft");
  });
});
