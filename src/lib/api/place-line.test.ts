import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLACE_TRY_MS,
  PLACE_WAIT_MS,
  PLACE_WAITERS,
  placeFreed,
  waitForPlace,
} from "./place-line";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "performance"] }));
afterEach(() => vi.useRealTimers());

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const never = () => vi.fn(async () => false);

/** A wait and whether it is over. */
function wait(
  attempt: () => Promise<boolean>,
  signal = new AbortController().signal,
  key = "k",
) {
  const state = { over: false };
  void waitForPlace(key, signal, attempt).then(() => (state.over = true));
  return state;
}

describe("waitForPlace", () => {
  it("tries until a place is free", async () => {
    let free = false;
    const attempt = vi.fn(async () => free);
    const state = wait(attempt);
    await later(3 * PLACE_TRY_MS);
    expect(state.over).toBe(false);
    free = true;
    await later(PLACE_TRY_MS);
    expect(state.over).toBe(true);
  });

  it("gives up when the time is up", async () => {
    const state = wait(never());
    await later(PLACE_WAIT_MS - 1);
    expect(state.over).toBe(false);
    await later(1);
    expect(state.over).toBe(true);
  });

  it("stops at once when the caller goes, and lets the next one try", async () => {
    const gone = new AbortController();
    const [one, two] = [never(), never()];
    const head = wait(one, gone.signal);
    const behind = wait(two);
    await later(3 * PLACE_TRY_MS);
    // Only the first of the line asks.
    expect(two).not.toHaveBeenCalled();
    const asked = one.mock.calls.length;
    gone.abort();
    await later(0);
    expect([head.over, behind.over]).toEqual([true, false]);
    expect(two).toHaveBeenCalledOnce();
    await later(3 * PLACE_TRY_MS);
    expect(one).toHaveBeenCalledTimes(asked);
    await later(PLACE_WAIT_MS);
  });

  it("goes on at once when a place is given back here", async () => {
    let free = false;
    const attempt = vi.fn(async () => free);
    const states = [wait(attempt), wait(attempt)];
    await later(1);
    free = true;
    placeFreed("k");
    await later(0);
    expect(states.map(({ over }) => over)).toEqual([true, true]);
  });

  it("takes no more than a line holds, per token", async () => {
    for (let n = 0; n < PLACE_WAITERS; n++) wait(never());
    const over = wait(never());
    const other = wait(never(), undefined, "other");
    await later(0);
    expect([over.over, other.over]).toEqual([true, false]);
    await later(PLACE_WAIT_MS);
    // The line is free again.
    const again = wait(never());
    await later(0);
    expect(again.over).toBe(false);
    await later(PLACE_WAIT_MS);
  });
});
