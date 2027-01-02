// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guestBoardPath, publicSharePath } from "@/lib/auth/routes";
import RootLayout, { generateViewport } from "../layout";
import { THEME_COOKIE } from "./theme";
import { THEME_CHANNEL, ThemeSwitch, ThemeSync } from "./theme-switch";
import { WithFrameTexts } from "../../../tests/intl";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
// What the server receives with the next request is the cookie the browser holds by then.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const found = document.cookie
        .split("; ")
        .find((part) => part.startsWith(`${name}=`));
      return found && { name, value: found.slice(name.length + 1) };
    },
  }),
}));

vi.mock("@/i18n/request-locale", () => ({
  requestLocale: async () => "de",
}));

const root = document.documentElement;
const radio = (name: string) =>
  screen.getByRole<HTMLInputElement>("radio", { name });
const metas = () =>
  [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) =>
    meta.getAttribute("content"),
  );

function themeColorTags() {
  for (const system of ["light", "dark"]) {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.setAttribute("media", `(prefers-color-scheme: ${system})`);
    document.head.append(meta);
  }
}

async function reload() {
  const html = await RootLayout({ children: null });
  const viewport = await generateViewport();
  return {
    theme: (html.props as { "data-theme"?: string })["data-theme"],
    colors: (viewport.themeColor as { color: string }[]).map((c) => c.color),
  };
}

afterEach(() => {
  cleanup();
  document.cookie = `${THEME_COOKIE}=; Max-Age=0; Path=/`;
  delete root.dataset.theme;
  document.head.replaceChildren();
});

describe("colour scheme", () => {
  it("applies a choice at once and keeps it over a reload", async () => {
    themeColorTags();
    render(<ThemeSwitch initial="system" />, { wrapper: WithFrameTexts });
    fireEvent.click(radio("Dunkel"));
    expect(root.dataset.theme).toBe("dark");
    expect(radio("Dunkel").checked).toBe(true);
    expect(metas()).toEqual(["#15171b", "#15171b"]);
    expect(await reload()).toEqual({
      theme: "dark",
      colors: ["#15171b", "#15171b"],
    });

    fireEvent.click(radio("Wie das System"));
    expect(root.dataset.theme).toBeUndefined();
    expect(metas()).toEqual(["#ffffff", "#15171b"]);
    expect(await reload()).toEqual({
      theme: undefined,
      colors: ["#ffffff", "#15171b"],
    });
  });

  it("follows a choice made in a second tab", async () => {
    render(
      <>
        <ThemeSync />
        <ThemeSwitch initial="system" />
      </>,
      { wrapper: WithFrameTexts },
    );
    document.cookie = `${THEME_COOKIE}=light; Path=/`;
    const otherTab = new BroadcastChannel(THEME_CHANNEL);
    otherTab.postMessage(null);
    await waitFor(() => expect(root.dataset.theme).toBe("light"));
    expect(radio("Hell").checked).toBe(true);
    otherTab.close();
  });

  it.each([
    ["a public page", publicSharePath("t".repeat(32))],
    ["the board of a guest", guestBoardPath("x")],
  ])("leaves %s with the system, without reading the cookie", (_, path) => {
    document.cookie = `${THEME_COOKIE}=dark; Path=/`;
    delete root.dataset.theme;
    const read = vi.spyOn(document, "cookie", "get");
    history.replaceState(null, "", path);
    render(<ThemeSync />);
    dispatchEvent(new Event("pageshow"));
    expect(read).not.toHaveBeenCalled();
    expect(root.dataset.theme).toBeUndefined();
    history.replaceState(null, "", "/");
    dispatchEvent(new Event("pageshow"));
    expect(root.dataset.theme).toBe("dark");
    read.mockRestore();
  });

  it("tells a second tab about a choice", async () => {
    const otherTab = new BroadcastChannel(THEME_CHANNEL);
    const told = new Promise((resolve) => (otherTab.onmessage = resolve));
    render(<ThemeSwitch initial="system" />, { wrapper: WithFrameTexts });
    fireEvent.click(radio("Hell"));
    await told;
    otherTab.close();
  });
});
