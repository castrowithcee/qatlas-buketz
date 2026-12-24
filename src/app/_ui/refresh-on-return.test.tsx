// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RefreshOnReturn } from "./refresh-on-return";

const refresh = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ refresh }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => vi.restoreAllMocks());

it("asks again when the tab is looked at, and not when it is left", () => {
  const state = vi.spyOn(document, "visibilityState", "get");
  const turn = (now: DocumentVisibilityState) => {
    state.mockReturnValue(now);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  render(<RefreshOnReturn />);
  turn("hidden");
  expect(refresh).not.toHaveBeenCalled();
  turn("visible");
  expect(refresh).toHaveBeenCalledTimes(1);
  cleanup();
  turn("visible");
  expect(refresh).toHaveBeenCalledTimes(1);
});
