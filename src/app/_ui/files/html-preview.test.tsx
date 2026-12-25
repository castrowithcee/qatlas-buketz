// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntry } from "@/lib/files/entries";
import type { TextPreview } from "@/lib/files/preview";
import { HtmlPreview } from "./html-preview";
import { Preview } from "./preview";

const NOTHING = { scripts: false, loaded: false };
const source = (more: Partial<TextPreview> = {}): TextPreview => ({
  text: "<p>Hallo</p>",
  isCut: false,
  missing: NOTHING,
  ...more,
});
const file = {
  id: "f",
  name: "seite.html",
  version: 2,
  contentType: "application/octet-stream",
  scanStatus: "clean",
} as FileEntry;
const frame = () => screen.queryByTitle("Vorschau von „seite.html“");
const click = (name: string, role = "button") =>
  fireEvent.click(screen.getByRole(role, { name }));

beforeEach(() => {
  // happy-dom would load the frame.
  Object.assign(window, { isSecureContext: true });
  (
    window as unknown as {
      happyDOM: { settings: { disableIframePageLoading: boolean } };
    }
  ).happyDOM.settings.disableIframePageLoading = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the preview of an HTML file", () => {
  it("shows the page without any right, the source on demand", () => {
    render(<HtmlPreview id="f" name="seite.html" source={source()} />);
    expect(frame()!.getAttribute("sandbox")).toBe("");
    expect(frame()!.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame()!.getAttribute("src")).toBe("/api/html-pages/f");
    expect(screen.queryByRole("note")).toBeNull();
    click("Quelltext", "tab");
    expect(frame()).toBeNull();
    expect(
      screen.getByRole("region", { name: "Inhalt von „seite.html“" })
        .textContent,
    ).toBe("<p>Hallo</p>");
  });

  it("says what is missing, and only that", () => {
    const { rerender } = render(
      <HtmlPreview
        id="f"
        name="seite.html"
        source={source({ missing: { scripts: true, loaded: false } })}
      />,
    );
    expect(screen.getByRole("note").textContent).toContain("Skripte");
    rerender(
      <HtmlPreview
        id="f"
        name="seite.html"
        source={source({ missing: { scripts: false, loaded: true } })}
      />,
    );
    expect(screen.getByRole("note").textContent).toContain("lädt Inhalte nach");
  });

  it("brings the page back when a link has led away from it", () => {
    render(<HtmlPreview id="f" name="seite.html" source={source()} />);
    const first = frame()!;
    fireEvent.load(first);
    // Nobody is in the frame, so nothing is loaded again.
    fireEvent.load(first);
    expect(frame()).toBe(first);
    first.tabIndex = 0;
    first.focus();
    fireEvent.load(first);
    expect(frame()).not.toBe(first);
    expect(screen.getByText(/Links aus der Datei/)).toBeTruthy();
    const second = frame()!;
    fireEvent.load(second);
    expect(frame()).toBe(second);
  });

  it("fills the window and leaves it again", () => {
    render(<HtmlPreview id="f" name="seite.html" source={source()} />);
    click("Vollbild");
    const full = screen.getByRole("dialog", {
      name: "Vollbild von „seite.html“",
    });
    expect(full.querySelector("iframe")!.getAttribute("sandbox")).toBe("");
    click("Vollbild beenden");
    expect(screen.queryByRole("dialog")).toBeNull();
    click("Vollbild");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("loads the source itself where nobody has", async () => {
    const answer = vi.fn(async () =>
      Response.json(source({ missing: { scripts: true, loaded: false } })),
    );
    vi.stubGlobal("fetch", answer);
    render(<HtmlPreview id="f" name="seite.html" />);
    expect(frame()).toBeTruthy();
    await act(async () => {});
    expect(answer.mock.calls[0]).toContain("/api/html-sources/f");
    expect((await screen.findByRole("note")).textContent).toContain("Skripte");
  });

  it("needs a connection over which the server knows a frame", () => {
    Object.assign(window, { isSecureContext: false });
    render(<HtmlPreview id="f" name="seite.html" source={source()} />);
    expect(frame()).toBeNull();
    expect(screen.getByText(/verschlüsselte Verbindung/)).toBeTruthy();
  });

  it("is the source without a script, never the page", () => {
    const html = renderToString(
      <HtmlPreview id="f" name="seite.html" source={source()} />,
    );
    expect(html).toContain("&lt;p&gt;Hallo");
    expect(html).not.toContain("<iframe");
  });
});

describe("the page of a file", () => {
  const show = (more: Partial<FileEntry> = {}, contentPath?: string) =>
    render(
      <Preview
        file={{ ...file, ...more }}
        text={source()}
        contentPath={contentPath}
      />,
    );

  it("shows HTML as a page, anew for each version", () => {
    const { rerender } = show();
    const first = frame();
    rerender(<Preview file={{ ...file, version: 3 }} text={source()} />);
    expect(frame()).toBeTruthy();
    expect(frame()).not.toBe(first);
  });

  it("shows only the source of other text, and to whoever inspects", () => {
    show({ name: "logo.svg" });
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByRole("region", { name: /^Inhalt/ }).textContent).toBe(
      "<p>Hallo</p>",
    );
    cleanup();
    show({}, "/api/inspections/i/files/f/content");
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("region", { name: /^Inhalt/ }).textContent).toBe(
      "<p>Hallo</p>",
    );
  });

  it("shows nothing of a file that is not released", () => {
    show({ scanStatus: "pending" });
    show({ scanStatus: "blocked" });
    expect(document.querySelector("iframe")).toBeNull();
  });
});
