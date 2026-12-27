// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useQuickSearch } from "./use-quick-search";

const QuickSearch = vi.hoisted(() => () => null);
vi.mock("./quick-search", () => ({ QuickSearch }));

const press = () => {
  const event = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

it("opens for a key pressed before the page was hydrated, and only once", async () => {
  expect(press()).toBe(true);
  const { result, rerender, unmount } = renderHook(
    (path: string) => useQuickSearch(path),
    { initialProps: "/a" },
  );
  await waitFor(() => expect(result.current.Dialog).toBe(QuickSearch));

  act(() => result.current.close());
  rerender("/b");
  expect(result.current.Dialog).toBeUndefined();
  act(() => void press());
  expect(result.current.Dialog).toBe(QuickSearch);

  unmount();
  expect(press()).toBe(false);
});

it("stays shut where it is off", async () => {
  const { result, rerender, unmount } = renderHook(
    (isOff: boolean) => useQuickSearch("/a", isOff),
    { initialProps: true },
  );
  expect(press()).toBe(false);
  expect(result.current.Dialog).toBeUndefined();
  rerender(false);
  act(() => void press());
  await waitFor(() => expect(result.current.Dialog).toBe(QuickSearch));
  unmount();
});
