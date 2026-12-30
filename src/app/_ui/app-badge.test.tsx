// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BADGE_MS, clearAppBadge, useAppBadge } from "./app-badge";
import { notificationsRead } from "./unread";

const set = vi.fn(() => Promise.resolve());
const clear = vi.fn(() => Promise.resolve());
const answer = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", answer);
  answer.mockImplementation(async () => Response.json({ count: 3 }));
  Object.assign(navigator, { setAppBadge: set, clearAppBadge: clear });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (navigator as Partial<Navigator>).setAppBadge;
});

const wait = () => act(() => vi.advanceTimersByTimeAsync(BADGE_MS));
const show = () =>
  renderHook(({ chat }) => useAppBadge(0, chat), {
    initialProps: { chat: 0 },
  });

describe("the number on the symbol of the app", () => {
  it("asks once for many changes and follows reading", async () => {
    const { rerender } = show();
    for (const chat of [1, 2, 3]) rerender({ chat });
    await wait();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(3);
    answer.mockImplementation(async () => Response.json({ count: 0 }));
    act(() => notificationsRead(["n"]));
    await wait();
    expect(clear).toHaveBeenCalled();
  });

  it("asks nothing in a browser without it", async () => {
    delete (navigator as Partial<Navigator>).setAppBadge;
    show();
    clearAppBadge();
    await wait();
    expect(answer).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});
