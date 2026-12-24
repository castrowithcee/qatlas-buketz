// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { offerUndo, UndoHost } from "./undo";

afterEach(() => {
  cleanup();
  offerUndo(null);
});

const button = () => screen.queryByRole("button", { name: "Rückgängig" });
const press = () => act(async () => void fireEvent.click(button()!));
const text = () => screen.getByRole("status").textContent;

it("shows the latest offer until it is used or closed", async () => {
  render(<UndoHost />);
  expect(text()).toBe("");
  act(() => offerUndo({ text: "Erstes.", undo: vi.fn() }));
  const undo = vi.fn(async () => ({ ok: true, message: "Zurück." }));
  act(() => offerUndo({ text: "Zweites.", undo }));
  expect(text()).toContain("Zweites.");
  expect(text()).not.toContain("Erstes.");
  await press();
  expect(undo).toHaveBeenCalledOnce();
  expect(text()).toContain("Zurück.");
  expect(button()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hinweis schließen" }));
  expect(text()).toBe("");
});

it("can be tried again after a refusal and without an answer", async () => {
  render(<UndoHost />);
  const undo = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, message: "Bleibt, wo es ist." })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ ok: true, message: "Zurück." });
  act(() => offerUndo({ text: "Verschoben.", undo }));
  await press();
  expect(screen.getByRole("alert").textContent).toContain("Bleibt, wo es ist.");
  await press();
  expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
  await press();
  expect(text()).toContain("Zurück.");
});
