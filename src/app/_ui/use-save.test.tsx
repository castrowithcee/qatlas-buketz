// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dropUnsent,
  takeUnsent,
  useSave,
  useSaved,
  type SaveAnswer,
} from "./use-save";

afterEach(() => {
  cleanup();
  dropUnsent();
  vi.useRealTimers();
});

const show = (
  send: (value: string, base: string) => Promise<SaveAnswer<string>>,
  { key = "account:text", value = "alt", version = 1 } = {},
) =>
  renderHook((props) => useSave<string>({ key, send, ...props }), {
    initialProps: { value, version },
  });
const never = () => new Promise<never>(() => {});

describe("useSave", () => {
  it("reports a missing answer, and notices later that the value was stored", async () => {
    vi.useFakeTimers();
    const { result, rerender } = show(never);
    act(() => result.current.edit("neu"));
    act(() => result.current.save());
    expect(result.current).toMatchObject({ state: "local", sending: true });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(result.current).toMatchObject({
      state: "failed",
      sending: false,
      value: "neu",
    });
    rerender({ value: "neu", version: 2 });
    expect(result.current).toMatchObject({ state: "confirmed", unsent: false });
    expect(sessionStorage.length).toBe(0);
  });

  it("keeps what was entered across a reload, and nothing once it is saved or dropped", async () => {
    const first = show(never);
    act(() => first.result.current.edit("neu"));
    first.unmount();
    // A reload starts with an empty memory.
    vi.resetModules();
    const fresh = await import("./use-save");
    const send = vi.fn(async (value: string) => ({
      status: "saved" as const,
      value,
      version: 2,
    }));
    const again = renderHook(() =>
      fresh.useSave({ key: "account:text", value: "alt", version: 1, send }),
    );
    expect(again.result.current).toMatchObject({ value: "neu", unsent: true });
    await act(async () => again.result.current.save());
    expect(send).toHaveBeenCalledWith("neu", "alt");
    expect(sessionStorage.length).toBe(0);

    act(() => again.result.current.edit("anders"));
    expect(sessionStorage.length).toBe(1);
    act(() => again.result.current.discard());
    expect(sessionStorage.length).toBe(0);
    act(() => again.result.current.edit("anders"));
    fresh.dropUnsent();
    expect(sessionStorage.length).toBe(0);
  });

  it("finishes sending after its component is gone", async () => {
    let answer!: (answer: SaveAnswer<string>) => void;
    const first = show(() => new Promise((resolve) => (answer = resolve)));
    act(() => first.result.current.edit("neu"));
    act(() => first.result.current.save());
    first.unmount();
    await act(async () => answer({ status: "refused", message: "Nein." }));
    const { result } = show(never);
    expect(result.current).toMatchObject({
      value: "neu",
      state: "failed",
      message: "Nein.",
    });
  });

  it("follows the server while nothing is entered", async () => {
    const { result, rerender } = show(async (value) => ({
      status: "saved",
      value,
      version: 2,
    }));
    act(() => result.current.edit("neu"));
    await act(async () => result.current.save());
    expect(result.current.value).toBe("neu");
    rerender({ value: "von jemand anderem", version: 3 });
    expect(result.current).toMatchObject({
      value: "von jemand anderem",
      state: undefined,
    });
    // Back to what is stored: nothing is left to save.
    act(() => result.current.edit("x"));
    act(() => result.current.edit("von jemand anderem"));
    expect(result.current.unsent).toBe(false);
  });

  it("keeps the mark until the last place that shows it is gone, and a pinned basis", async () => {
    const send = vi.fn(async (value: string) => ({
      status: "saved" as const,
      value,
      version: 3,
    }));
    const place = renderHook(() =>
      useSaved({ key: "account:text", value: "fremd", version: 2 }),
    );
    const input = renderHook(() =>
      useSave({
        key: "account:text",
        value: "alt",
        version: 1,
        pinned: true,
        send,
      }),
    );
    act(() => input.result.current.edit("neu"));
    expect(place.result.current.value).toBe("neu");
    await act(async () => input.result.current.save());
    expect(send).toHaveBeenCalledWith("neu", "alt");
    input.unmount();
    expect(place.result.current).toMatchObject({
      value: "neu",
      state: "confirmed",
    });
    place.unmount();
    expect(show(send).result.current.state).toBeUndefined();
  });
});

describe("takeUnsent", () => {
  it("takes what is below the prefix, and a late answer brings nothing back", async () => {
    let answer!: (answer: SaveAnswer<string>) => void;
    const mine = show(() => new Promise((resolve) => (answer = resolve)), {
      key: "account:project:p:text",
    });
    const other = show(never, { key: "account:project:q:text" });
    act(() => mine.result.current.edit("neu"));
    act(() => other.result.current.edit("bleibt"));
    act(() => mine.result.current.save());
    let taken: unknown;
    act(() => void (taken = takeUnsent("account:project:p:")));
    expect(taken).toEqual([{ name: "text", value: "neu", base: "alt" }]);
    await act(async () => answer({ status: "refused", message: "Nein." }));
    expect(Object.keys(sessionStorage)).toEqual([
      "buketz.unsent:account:project:q:text",
    ]);
    expect(mine.result.current.unsent).toBe(false);
    expect(other.result.current.value).toBe("bleibt");
  });
});
