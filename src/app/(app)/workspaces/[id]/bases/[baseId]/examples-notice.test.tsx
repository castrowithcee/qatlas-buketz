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
import { LockMark } from "@/app/_ui/lock";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import { ExamplesNotice, type EndExamples } from "./examples-notice";

afterEach(() => {
  cleanup();
  offerUndo(null);
});

const NOTICE = "Diese Base enthält Beispieleinträge.";
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) =>
  act(async () => void fireEvent.click(button(name)));

/** As the layout, which has no notice once there are no examples. */
function View({ end }: { end: EndExamples }) {
  const [hasExamples, setHasExamples] = useState(true);
  return (
    <>
      <LockMark lock={null} setLock={vi.fn()} />
      {hasExamples && (
        <ExamplesNotice
          end={async (deletes) => {
            const answer = await end(deletes);
            setHasExamples(false);
            return answer;
          }}
        />
      )}
      <UndoHost />
    </>
  );
}

it.each([
  ["Beispiele entfernen", true],
  ["Beispiele behalten", false],
])(
  "%s with one click, says what came of it and goes",
  async (name, deletes) => {
    const end = vi.fn(async () => ({ ok: true, message: "So ist es." }));
    render(<View end={end} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    button(name).focus();
    await click(name);
    expect(end.mock.calls).toEqual([[deletes]]);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("So ist es.");
    await act(() => new Promise((done) => setTimeout(done, 10)));
    expect(document.activeElement).toBe(button("Offen, sperren"));
  },
);

it("does nothing more until the first answer is there", async () => {
  let answer!: (said: { ok: boolean; message: string }) => void;
  const end = vi.fn<EndExamples>(() => new Promise((done) => (answer = done)));
  render(<View end={end} />);
  await click("Beispiele entfernen");
  expect(button("Beispiele entfernen").getAttribute("aria-busy")).toBe("true");
  expect(button("Beispiele behalten").getAttribute("aria-busy")).toBe("false");
  await click("Beispiele entfernen");
  await click("Beispiele behalten");
  expect(end).toHaveBeenCalledTimes(1);
  await act(async () => answer({ ok: true, message: "Fertig." }));
  expect(screen.queryByText(NOTICE)).toBeNull();
});

it("stays when the server does not answer, and says so", async () => {
  render(<View end={() => Promise.reject(new Error("offline"))} />);
  await click("Beispiele entfernen");
  expect(screen.getByText(NOTICE)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Keine Antwort");
});
