// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SeenAsEnded } from "./seen-as-ended";

const at = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => at.path }));
afterEach(cleanup);

it("leads back to the own sight from the address of a person alone", () => {
  at.path = "/workspaces/w/apps/a/ansehen-als/mia/page";
  const { unmount } = render(<SeenAsEnded />);
  expect(
    screen
      .getByRole("link", { name: "Zur eigenen Sicht" })
      .getAttribute("href"),
  ).toBe("/workspaces/w/apps/a");
  unmount();
  at.path = "/workspaces/w/apps/a/page";
  render(<SeenAsEnded />);
  expect(screen.queryByRole("link")).toBeNull();
});
