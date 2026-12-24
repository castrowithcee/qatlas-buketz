// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet, SheetActions } from "./sheet";

function Host() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Öffnen
      </button>
      {open && (
        <Sheet title="Blatt" onClose={() => setOpen(false)}>
          <input aria-label="Name" />
        </Sheet>
      )}
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  render(<Host />);
  const trigger = screen.getByRole("button", { name: "Öffnen" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe("Sheet", () => {
  it("takes the focus, closes with Escape and gives the focus back", () => {
    const trigger = open();
    const dialog = screen.getByRole<HTMLDialogElement>("dialog", {
      name: "Blatt",
    });
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(dialog);
    const input = screen.getByRole("textbox", { name: "Name" });
    input.focus();
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(dialog.open).toBe(true);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on a cancel request and with its close button", () => {
    const trigger = open();
    fireEvent(screen.getByRole("dialog"), new Event("cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("is a panel beside the page on a wide screen, and modal otherwise", () => {
    const modal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    for (const wide of [false, true]) {
      vi.stubGlobal("matchMedia", () => ({
        matches: wide,
        addEventListener() {},
        removeEventListener() {},
      }));
      modal.mockClear();
      render(
        <Sheet side footer={null} title="Aufgabe" onClose={() => {}}>
          Inhalt
        </Sheet>,
      );
      const dialog = screen.getByRole<HTMLDialogElement>("dialog");
      expect(dialog.open).toBe(true);
      expect(modal).toHaveBeenCalledTimes(wide ? 0 : 1);
      expect(dialog.hasAttribute("data-side-panel")).toBe(wide);
      expect(screen.queryByRole("button", { name: "Fertig" })).toBeNull();
      cleanup();
    }
  });

  it("shows a head in place of its title, with the actions of its content", () => {
    const content = (
      <SheetActions>
        <button type="button">Aktion</button>
      </SheetActions>
    );
    const { unmount } = render(
      <Sheet title="Aufgabe" head={<a href="/p">Projekt</a>} onClose={() => {}}>
        {content}
      </Sheet>,
    );
    const head = screen
      .getByRole("dialog", { name: "Aufgabe" })
      .querySelector("header")!;
    expect(
      [...head.querySelectorAll("a, button")].map(
        (one) => one.textContent || one.getAttribute("aria-label"),
      ),
    ).toEqual(["Projekt", "Aktion", "Schließen"]);
    unmount();
    render(content);
    expect(screen.getByText("Aktion")).toBeTruthy();
  });
});
