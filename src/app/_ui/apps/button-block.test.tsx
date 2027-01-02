// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEntry } from "@/lib/apps";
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

const show = (data: AppData, entry?: AppEntry) => {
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
        entry={entry}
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
    wine(1),
  );
  fireEvent.click(button);
  fireEvent.click(button);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(press).toHaveBeenCalledTimes(1);
  expect(press).toHaveBeenCalledWith("b", "wine-1");
  expect(told()).toBe("„Inventur anstoßen“: Regel ausgeführt");
});

it("names no entry on a page without a chosen one, also when it is gone", async () => {
  const press = vi
    .fn()
    .mockResolvedValueOnce({ status: "pressed", runId: "r" })
    .mockResolvedValue({ status: "gone" });
  const run = vi.fn(async () => null);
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
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(press).toHaveBeenCalledWith("b", null);
  expect(run).toHaveBeenCalledWith("b", null, "r");
  expect(told()).toBe(
    "„Inventur anstoßen“: Ausgelöst. Diesen Knopf gibt es nicht mehr.",
  );
  fireEvent.click(button);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(told()).toBe("Diesen Knopf gibt es nicht mehr.");
});

it("is locked with a reason without the right", () => {
  const button = show(dataOf({ lockedNote: "Nur gelesen." }), wine(1));
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("Nur gelesen.")).toBeTruthy();
  fireEvent.click(button);
  expect(told()).toBe("Nur gelesen.");
});

it("shows a color of its own also while it cannot be pressed", () => {
  const scene: AppScene = {
    ...{ data: dataOf({}), fields: {}, timeZone: "Europe/Berlin", round: 0 },
    known: new KnownEntries(),
  };
  render(
    <AppSceneProvider value={scene}>
      <ButtonBlock
        block={{
          ...{ id: "b", x: 0, y: 0, w: 3, h: 1 },
          type: "button",
          label: "Los",
          color: "#ffee00",
        }}
      />
    </AppSceneProvider>,
  );
  const { style } = screen.getByRole("button", { name: "Los" });
  expect([style.background, style.color]).toEqual(["#ffee00", "#000000"]);
});
