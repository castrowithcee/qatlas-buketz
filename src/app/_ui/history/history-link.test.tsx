// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryBack, HistoryLink } from "./history-link";

const next = vi.hoisted(() => ({ back: vi.fn(), pathname: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: next.back }),
  usePathname: () => next.pathname,
}));
const followed = vi.fn();
vi.mock("next/link", () => ({
  default: ({ onClick, ...link }: ComponentProps<"a">) => (
    <a
      {...link}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) followed(link.href);
        event.preventDefault();
      }}
    />
  ),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const goBack = (pathname: string, init = {}) => {
  next.pathname = pathname;
  render(
    <HistoryBack href="/a" label="Zurück zu A" className="">
      Zurück
    </HistoryBack>,
  );
  fireEvent.click(screen.getByRole("link", { name: "Zurück zu A" }), init);
};

describe("the way back from a history", () => {
  it("leads to its object when it was opened by its address", () => {
    goBack("/b/verlauf");
    expect(next.back).not.toHaveBeenCalled();
    expect(followed).toHaveBeenCalledWith("/a");
  });

  it("leads to where it was opened from, but not in another tab", () => {
    render(<HistoryLink href="/a/verlauf" />);
    fireEvent.click(screen.getByRole("link", { name: "Verlauf" }));
    goBack("/a/verlauf");
    expect(next.back).toHaveBeenCalledOnce();
    cleanup();
    goBack("/a/verlauf", { ctrlKey: true });
    expect(next.back).toHaveBeenCalledOnce();
  });
});
