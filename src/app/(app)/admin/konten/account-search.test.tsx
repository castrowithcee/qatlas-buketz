// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TYPING_MS } from "@/app/_ui/search/use-search-address";
import { AccountSearch } from "./account-search";

const router = { replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
window.scrollTo = vi.fn();

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  router.replace.mockClear();
});

const lastAddress = () => router.replace.mock.lastCall?.[0];

describe("search and filter of the accounts", () => {
  it("searches while one types and keeps the filter", async () => {
    vi.useFakeTimers();
    render(<AccountSearch loaded={{ text: "", status: "gesperrt" }} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Konto suchen" }), {
      target: { value: "anna" },
    });
    await act(() => vi.advanceTimersByTimeAsync(TYPING_MS));
    expect(lastAddress()).toBe("/admin/konten?suche=anna&status=gesperrt");
  });

  it("sets and lifts the filter", () => {
    render(<AccountSearch loaded={{ text: "a", status: null }} />);
    const all = screen.getByRole("button", { name: "Alle" });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Gäste" }));
    expect(lastAddress()).toBe("/admin/konten?suche=a&status=gaeste");
  });
});
