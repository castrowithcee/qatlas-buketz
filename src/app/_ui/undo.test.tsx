// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dismissNotice, NOTICE_MS, offerUndo, UndoHost } from "./undo";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  act(() => void offerUndo(null));
  vi.useRealTimers();
});

const text = () => screen.getByRole("status").textContent;
const buttons = () => screen.queryAllByRole("button", { name: "Rückgängig" });
const press = (button: Element) =>
  act(async () => void fireEvent.click(button));
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const ok = (message: string) => vi.fn(async () => ({ ok: true, message }));
const offer = (name: string, undo = ok(`„${name}“ ist wieder da.`)) => {
  act(() => offerUndo({ text: `„${name}“ gelöscht.`, undo }));
  return undo;
};
const point = (at: Element, clientX: number) =>
  fireEvent(
    at,
    new PointerEvent("pointermove", {
      ...{ bubbles: true, pointerType: "mouse", clientX },
    }),
  );
const card = (part: string) =>
  screen.getByText(new RegExp(part)).parentElement as HTMLElement;

it("stacks three, the newest first, each with its own way back", async () => {
  render(<UndoHost />);
  const first = offer("Eins");
  offer("Zwei");
  offer("Drei");
  expect(text()!.indexOf("Drei")).toBeLessThan(text()!.indexOf("Eins"));
  expect(buttons()).toHaveLength(3);
  await press(within(card("Eins")).getByRole("button", { name: "Rückgängig" }));
  expect(first).toHaveBeenCalledOnce();
  expect(text()).toContain("„Eins“ ist wieder da.");
  expect(buttons()).toHaveLength(2);
  // The answer runs out like any message.
  act(() => (document.activeElement as HTMLElement).blur());
  pass(NOTICE_MS);
  expect(text()).toBe("");
});

it("makes room for a fourth and is gone after five seconds", () => {
  render(<UndoHost />);
  for (const name of ["Eins", "Zwei", "Drei", "Vier"]) offer(name);
  expect(text()).not.toContain("Eins");
  expect(buttons()).toHaveLength(3);
  pass(NOTICE_MS - 1);
  expect(buttons()).toHaveLength(3);
  pass(1);
  expect(text()).toBe("");
});

it("keeps errors until closed and lets further ones wait", async () => {
  render(<UndoHost />);
  for (const name of ["a", "b", "c", "d"]) {
    act(() => offerUndo({ text: `Fehler ${name}.`, failed: true }));
  }
  act(() => offerUndo({ text: "Nebenbei." }));
  pass(10 * NOTICE_MS);
  expect(screen.getAllByRole("alert")).toHaveLength(3);
  expect(text()).not.toContain("Fehler d.");
  expect(text()).not.toContain("Nebenbei.");
  await press(
    within(card("Fehler a")).getByRole("button", { name: "Hinweis schließen" }),
  );
  expect(text()).toContain("Fehler d.");
  await press(
    within(card("Fehler b")).getByRole("button", { name: "Hinweis schließen" }),
  );
  expect(text()).toContain("Nebenbei.");
  pass(NOTICE_MS);
  expect(text()).not.toContain("Nebenbei.");
});

it("waits while the pointer or the focus is on it", () => {
  render(<UndoHost />);
  offer("Eins");
  pass(2000);
  point(document.body, 1);
  point(buttons()[0]!, 2);
  pass(NOTICE_MS);
  expect(text()).toContain("Eins");
  point(document.body, 3);
  act(() => {
    fireEvent.keyDown(document.body, { key: "F8" });
  });
  expect(document.activeElement).toBe(buttons()[0]);
  pass(NOTICE_MS);
  expect(text()).toContain("Eins");
  act(() => (document.activeElement as HTMLElement).blur());
  pass(2999);
  expect(text()).toContain("Eins");
  pass(1);
  expect(text()).toBe("");
});

it("does not wait for a pointer at rest when something scrolls below it", () => {
  render(<UndoHost />);
  point(document.body, 1);
  offer("Eins");
  point(buttons()[0]!, 1);
  pass(NOTICE_MS);
  expect(text()).toBe("");
});

it("waits for neither a finger nor a focus that no key has set", () => {
  render(<UndoHost />);
  act(() => offerUndo({ text: "Gelöscht.", undo: ok(""), focus: true }));
  fireEvent.pointerDown(document.body);
  act(() => buttons()[0]!.blur());
  act(() => buttons()[0]!.focus());
  fireEvent.touchStart(buttons()[0]!);
  point(document.body, 1);
  point(buttons()[0]!, 2);
  pass(NOTICE_MS);
  expect(text()).toBe("");
});

it("gives the focus back when the message with it goes", async () => {
  render(
    <>
      <button type="button">Vorher</button>
      <UndoHost />
    </>,
  );
  const before = screen.getByRole("button", { name: "Vorher" });
  act(() => before.focus());
  offer("Eins");
  act(() => {
    fireEvent.keyDown(before, { key: "F8" });
  });
  await press(screen.getByRole("button", { name: "Hinweis schließen" }));
  expect(document.activeElement).toBe(before);
});

it("can be tried again after a refusal and without an answer", async () => {
  render(<UndoHost />);
  const undo = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, message: "Bleibt, wo es ist." })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ ok: true, message: "Zurück." });
  act(() => offerUndo({ text: "Verschoben.", undo }));
  await press(buttons()[0]!);
  pass(NOTICE_MS);
  expect(screen.getByRole("alert").textContent).toContain("Bleibt, wo es ist.");
  await press(buttons()[0]!);
  expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
  await press(buttons()[0]!);
  expect(text()).toContain("Zurück.");
  expect(buttons()).toHaveLength(0);
});

it("withdraws and replaces by key without touching others", () => {
  render(<UndoHost />);
  offer("Eins");
  act(() => offerUndo({ text: "Läuft.", key: "rule" }));
  act(() => offerUndo({ text: "Fertig.", key: "rule" }));
  expect(text()).not.toContain("Läuft.");
  act(() => dismissNotice("rule"));
  expect(text()).not.toContain("Fertig.");
  expect(text()).toContain("Eins");
});

it("shows a message only in the sheet on top, then behind it again", () => {
  const view = (isOpen: boolean) => (
    <>
      <UndoHost />
      {isOpen && (
        <section aria-label="Blatt">
          <UndoHost inSheet />
        </section>
      )}
    </>
  );
  const { rerender } = render(view(true));
  offer("Eins");
  expect(buttons()).toHaveLength(1);
  const sheet = within(screen.getByRole("region", { name: "Blatt" }));
  expect(sheet.getByRole("button", { name: "Rückgängig" })).toBe(buttons()[0]);
  rerender(view(false));
  expect(buttons()).toHaveLength(1);
  rerender(view(true));
  expect(buttons()).toHaveLength(1);
});
