// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { LockMark, LockNotice, type SetLock } from "./lock";
import { offerUndo, UndoHost } from "./undo";

afterEach(() => {
  cleanup();
  offerUndo(null);
});

const answers = { true: "Gesperrt. Mehr nicht.", false: "Entsperrt" };
const asked = vi.fn();

function View({ canSet = true, wasLocked = false }) {
  const [isLocked, setLocked] = useState(wasLocked);
  const change: SetLock = async (next) => {
    asked(next);
    setLocked(next);
    return { ok: true, message: answers[`${next}`] };
  };
  const setLock = canSet ? change : undefined;
  return (
    <>
      <LockMark isLocked={isLocked} setLock={setLock} />
      {isLocked && <LockNotice setLock={setLock}>Hier ist zu.</LockNotice>}
      <UndoHost />
    </>
  );
}
const click = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

it("locks with one click, says so and takes it back", async () => {
  render(<View />);
  expect(screen.queryByText("Hier ist zu.")).toBeNull();
  const button = screen.getByRole("button", { name: "Offen, sperren" });
  await click("Offen, sperren");
  expect(asked).toHaveBeenLastCalledWith(true);
  screen.getByText("Hier ist zu.");
  expect(screen.getByRole("status").textContent).toContain(answers.true);
  // The same button, so that the focus stays on it.
  expect(screen.getByRole("button", { name: "Gesperrt, entsperren" })).toBe(
    button,
  );

  await click("Rückgängig");
  expect(asked).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole("status").textContent).toContain(answers.false);
  expect(screen.queryByText("Hier ist zu.")).toBeNull();
});

it("unlocks from the note, and leaves the focus at the lock", async () => {
  render(<View wasLocked />);
  screen.getByRole("button", { name: "Entsperren" }).focus();
  await click("Entsperren");
  await act(() => new Promise((done) => setTimeout(done, 10)));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Offen, sperren" }),
  );
});

it("shows everybody else only that it is locked", () => {
  const { unmount } = render(<View canSet={false} />);
  expect(document.body.textContent).toBe("");
  unmount();
  render(<View canSet={false} wasLocked />);
  screen.getByText("Gesperrt");
  screen.getByText("Hier ist zu.");
  expect(screen.queryByRole("button")).toBeNull();
});

it("says why nothing was changed", async () => {
  const refuse = async () => ({ ok: false, message: "Das geht nicht." });
  render(
    <>
      <LockMark isLocked={false} setLock={refuse} />
      <UndoHost />
    </>,
  );
  await click("Offen, sperren");
  screen.getByText("Das geht nicht.");
  expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
});
