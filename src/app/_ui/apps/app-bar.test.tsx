// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppBar } from "./app-bar";

afterEach(cleanup);
const pages = [
  { id: "a", name: "Heute", icon: "wine", href: "/a" },
  { id: "b", name: "Weine", icon: null, href: "/b" },
];
const show = (shown: typeof pages, leaveTo: string | null = "/raus") =>
  render(
    <AppBar
      name="Lager"
      icon={null}
      color="#2f5fd0"
      leaveTo={leaveTo}
      pages={shown}
      current="b"
    />,
  );

describe("the head of an app", () => {
  it("leads out and to the pages", () => {
    show(pages);
    expect(
      screen.getByRole("link", { name: "App verlassen" }).getAttribute("href"),
    ).toBe("/raus");
    const links = within(
      screen.getByRole("navigation", { name: "Seiten der App" }),
    ).getAllByRole("link");
    expect(
      links.map((link) => [
        link.textContent,
        link.getAttribute("href"),
        link.getAttribute("aria-current"),
      ]),
    ).toEqual([
      ["Heute", "/a", null],
      ["Weine", "/b", "page"],
    ]);
  });

  it("has no navigation with a single page", () => {
    show(pages.slice(1));
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.getByText("Lager")).toBeTruthy();
  });

  it("has no way out for whoever has nothing but this app", () => {
    show(pages, null);
    expect(screen.queryByRole("link", { name: "App verlassen" })).toBeNull();
    expect(screen.getByRole("link", { name: "Heute" })).toBeTruthy();
  });
});
