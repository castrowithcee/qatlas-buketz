// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offerUndo } from "../undo";
import { ButtonBlock } from "./button-block";
import { AppSceneProvider, type AppData, type AppScene } from "./data";
import { KnownEntries } from "./known";
import { dataOf, wine } from "./test-app";

vi.mock("../undo", () => ({ offerUndo: vi.fn() }));
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(offerUndo).mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = (data: AppData) => {
  const scene: AppScene = {
    ...{ data, fields: {}, timeZone: "Europe/Berlin", round: 0 },
    known: new KnownEntries(),
  };
  render(
    <AppSceneProvider value={scene}>
      <ButtonBlock
        block={{
          ...{ id: "b", x: 0, y: 0, w: 3, h: 1 },
          type: "button",
          label: "Inventur anstoßen",
        }}
        entry={wine(1)}
      />
    </AppSceneProvider>,
  );
  return screen.getByRole("button", { name: "Inventur anstoßen" });
};
const told = () => vi.mocked(offerUndo).mock.calls.at(-1)![0]!.text;

it("presses once while it runs, and tells what became of it", async () => {
  const press = vi.fn(async () => ({ status: "pressed", runId: "r" }) as const);
  const run = vi.fn(async () => ({ status: "done", reason: null }) as const);
  const button = show(
    dataOf({
      edit: {
        ...{ inputsKey: "k:", account: { id: "me", name: "Jana" } },
        change: async () => ({ status: "refused" }),
        press,
        run,
      },
    }),
  );
  fireEvent.click(button);
  fireEvent.click(button);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(press).toHaveBeenCalledTimes(1);
  expect(press).toHaveBeenCalledWith("b", "wine-1");
  expect(told()).toBe("Regel ausgeführt");
});

it("is locked with a reason without the right", () => {
  const button = show(dataOf({ lockedNote: "Nur gelesen." }));
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("Nur gelesen.")).toBeTruthy();
  fireEvent.click(button);
  expect(told()).toBe("Nur gelesen.");
});
