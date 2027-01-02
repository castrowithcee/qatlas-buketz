// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConnectionTold,
  RESTORED_MS,
  RESTORED_TEXT,
  SaveMark,
  SLOW_AFTER_MS,
  type SaveState,
} from "./save-state";
import { saveMark } from "./test-save-mark";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** What a screen reader is told. */
const said = () => screen.getByRole("status").textContent;

function mark(state: SaveState, isOffline?: boolean) {
  const view = render(<SaveMark state={state} isOffline={isOffline} />);
  return (next: SaveState, offline = isOffline) =>
    view.rerender(<SaveMark state={next} isOffline={offline} />);
}

function goOnline(isOnline: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(isOnline);
  act(
    () => void window.dispatchEvent(new Event(isOnline ? "online" : "offline")),
  );
}

describe("the save mark", () => {
  it.each(["local", "saving", "confirmed"] as const)(
    "shows and says nothing for %s at first",
    (state) => {
      mark(state);

      expect(saveMark(state).hasAttribute("hidden")).toBe(true);
      expect(said()).toBe("");
    },
  );

  it("says nothing about a normal save", () => {
    const next = mark("confirmed");
    next("local");
    wait(SLOW_AFTER_MS - 1);
    next("confirmed");
    wait(SLOW_AFTER_MS);

    expect(said()).toBe("");
  });

  it("hints at a slow save, counted from the first unconfirmed change", () => {
    const next = mark("local");
    wait(SLOW_AFTER_MS - 1_000);
    next("saving");
    wait(999);
    expect(said()).toBe("");
    wait(1);
    expect(said()).toBe("Wird noch gespeichert");

    next("local");
    expect(said()).toBe("Noch nicht gespeichert");
    next("confirmed");
    expect(said()).toBe("");
  });

  it("says at once that saving failed, then for a moment that all is saved", () => {
    const next = mark("saving");
    next("failed");
    expect(said()).toBe("Speichern fehlgeschlagen");

    next("saving");
    expect(said()).toBe("Wird noch gespeichert");
    next("confirmed");
    expect(said()).toBe(RESTORED_TEXT);
    wait(RESTORED_MS);
    expect(said()).toBe("");
    expect(saveMark("confirmed").hasAttribute("hidden")).toBe(true);
  });

  it("tells a lost connection at once, and its return only when all is saved", () => {
    const next = mark("confirmed");
    goOnline(false);
    expect(said()).toBe("");
    next("local");
    expect(said()).toBe("Keine Verbindung, noch nicht gespeichert");

    goOnline(true);
    expect(said()).toBe("Noch nicht gespeichert");
    next("confirmed");
    expect(said()).toBe(RESTORED_TEXT);
  });

  it("leaves the lost connection to the notice beside it", () => {
    const next = mark("local", true);
    wait(SLOW_AFTER_MS);
    expect(said()).toBe("");

    next("saving", false);
    next("confirmed", false);
    expect(said()).toBe(RESTORED_TEXT);
  });

  it.each([
    ["ok", RESTORED_TEXT],
    ["offline", ""],
  ] as const)(
    "tells of its own connection while that of the page is %s",
    (told, text) => {
      const look = (state: SaveState, isOffline: boolean) => (
        <ConnectionTold value={told}>
          <SaveMark state={state} isOffline={isOffline} />
        </ConnectionTold>
      );
      const { rerender } = render(look("local", true));
      rerender(look("confirmed", false));
      expect(said()).toBe(text);
    },
  );
});
