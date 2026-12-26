// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Sheet } from "./sheet";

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

afterEach(cleanup);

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

  it("closes on a click beside it, but not when marking text ends there", () => {
    const trigger = open();
    const dialog = screen.getByRole("dialog");
    fireEvent.mouseDown(screen.getByRole("textbox", { name: "Name" }));
    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).toBe(dialog);
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("shows a head in place of its title", () => {
    render(
      <Sheet title="Suche" head={<a href="/p">Projekt</a>} onClose={() => {}}>
        Inhalt
      </Sheet>,
    );
    const head = screen
      .getByRole("dialog", { name: "Suche" })
      .querySelector("header")!;
    expect(head.querySelector("a")?.textContent).toBe("Projekt");
  });
});
