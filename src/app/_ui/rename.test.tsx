// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Rename } from "./rename";

function Host({ save }: { save: (name: string) => Promise<string | void> }) {
  const [open, setOpen] = useState(false);
  return (
    <div onKeyDown={(event) => outer(event.key)}>
      <button type="button" onClick={() => setOpen(true)}>
        Umbenennen
      </button>
      {open && (
        <Rename
          name="Alt"
          maxLength={10}
          save={save}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

const outer = vi.fn();

function open(save = vi.fn(async (): Promise<string | void> => {})) {
  render(<Host save={save} />);
  const trigger = screen.getByRole("button");
  trigger.focus();
  fireEvent.click(trigger);
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  return { save, trigger, input };
}

const type = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });

afterEach(() => {
  cleanup();
  outer.mockClear();
});

describe("Rename", () => {
  it("selects the name and saves it once with Enter, although it then blurs", async () => {
    const { save, trigger, input } = open();
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
    expect(input.maxLength).toBe(10);
    type(input, " Neu ");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(save.mock.calls).toEqual([["Neu"]]);
    expect(document.activeElement).toBe(trigger);
  });

  it("discards with Escape, which reaches nothing around it", () => {
    const { save, trigger, input } = open();
    type(input, "Neu");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it("saves on leaving, and not an empty or unchanged name", async () => {
    for (const [value, calls] of [
      ["Neu", 1],
      ["  ", 0],
      ["Alt", 0],
    ] as const) {
      const { save, input } = open();
      type(input, value);
      fireEvent.blur(input);
      await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
      expect(save).toHaveBeenCalledTimes(calls);
      cleanup();
    }
  });

  it("leaves Enter and Escape to the input method while it composes", () => {
    const { save, input } = open();
    type(input, "Neu");
    for (const key of ["Enter", "Escape"]) {
      fireEvent.keyDown(input, { key, isComposing: true });
    }
    expect(save).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).not.toBeNull();
  });

  it("stays open and names the error", async () => {
    const { input } = open(vi.fn(async () => "Schon vergeben."));
    type(input, "Neu");
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Schon vergeben.");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("takes up what was typed when it is rendered anew elsewhere", () => {
    let text = "";
    const draft = { read: () => text, write: (next: string) => (text = next) };
    const field = (key: string) => (
      <Rename
        key={key}
        name="Alt"
        draft={draft}
        save={async () => {}}
        onClose={() => {}}
      />
    );
    const { rerender } = render(field("a"));
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "Neu" } });
    rerender(field("b"));
    const input = screen.getByRole<HTMLInputElement>("textbox");
    expect(input.value).toBe("Neu");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(text).toBe("");
  });
});
