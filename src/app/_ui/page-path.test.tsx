// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PagePath } from "./page-path";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const show = (...names: string[]) =>
  render(
    <PagePath steps={names.map((name) => ({ name, href: `/${name}` }))} />,
  );
const links = () => screen.getAllByRole("link").map((one) => one.textContent);

describe("PagePath", () => {
  it("shows a short way whole", () => {
    show("Seiten", "Eins", "Zwei");
    expect(links()).toEqual(["Seiten", "Eins", "Zwei"]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("puts the middle of a long one into a menu", () => {
    show("Seiten", "Eins", "Zwei", "Drei", "Vier");
    expect(links()).toEqual(["Seiten", "Vier"]);
    expect(
      screen.getByRole("button", { name: "Übergeordnete Seiten zeigen" }),
    ).toBeTruthy();
    const items = screen.getAllByRole("menuitem", { hidden: true });
    expect(items.map((one) => one.textContent)).toEqual([
      "Eins",
      "Zwei",
      "Drei",
    ]);
    fireEvent.click(items[1]!);
    expect(router.push).toHaveBeenCalledWith("/Zwei");
  });
});
