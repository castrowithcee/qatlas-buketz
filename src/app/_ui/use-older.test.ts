// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOlder } from "./use-older";

afterEach(cleanup);

const page = (ids: string, next: string | null) => ({
  items: [...ids].map((id) => ({ id })),
  next,
});
const show = (first: ReturnType<typeof page>) =>
  renderHook(({ first }) => useOlder(first, async () => page("dc", null)), {
    initialProps: { first },
  });

describe("useOlder", () => {
  it("keeps what was loaded before and drops what left the new first page", async () => {
    const { result, rerender } = show(page("gfe", "e"));
    const ids = () => result.current.items.map(({ id }) => id).join("");
    await act(() => result.current.loadOlder());
    expect(ids()).toBe("gfedc");
    rerender({ first: page("hge", "e") });
    expect(ids()).toBe("hgedc");
    // A page without a next one is the whole list.
    rerender({ first: page("hg", null) });
    expect(ids()).toBe("hg");
  });

  it("begins anew instead of hiding a gap after many new items", async () => {
    const older = vi.fn(async (after: string) =>
      after === "k" ? page("jihg", "g") : page("dc", null),
    );
    const { result, rerender } = renderHook(
      ({ first }) => useOlder(first, older),
      { initialProps: { first: page("gfe", "e") } },
    );
    const ids = () => result.current.items.map(({ id }) => id).join("");
    await act(() => result.current.loadOlder());
    expect(ids()).toBe("gfedc");
    rerender({ first: page("mlk", "k") });
    expect(ids()).toBe("mlk");
    expect(result.current.more).toBe(true);
    await act(() => result.current.loadOlder());
    expect(ids()).toBe("mlkjihg");
  });
});
