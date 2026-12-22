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

  it("selects an item and gives the focus back", () => {
    const onSelect = vi.fn();
    render(<Menu label="Aktionen" items={items} onSelect={onSelect} />);
    fireEvent.click(item("Löschen"));
    expect(onSelect).toHaveBeenCalledWith("c");
    expect(document.activeElement).toBe(trigger());
  });
});
