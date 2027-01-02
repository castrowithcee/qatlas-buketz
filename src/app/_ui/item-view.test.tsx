// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenAs } from "@/lib/accounts/open-as-rules";
import { HistoryBack, HistoryLink } from "./history/history-link";
import { isItemOver, ItemActions, ItemPage, ItemSheet } from "./item-view";
import { OpenAsProvider } from "./open-as";
import { offerUndo } from "./undo";

const next = vi.hoisted(() => ({
  pathname: "/p",
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => next.pathname,
  useRouter: () => next.router,
}));

/** Of the window, in CSS pixels. */
let width = 1280;
const listeners = new Set<() => void>();
const resize = (to: number) =>
  act(() => {
    width = to;
    for (const listener of listeners) listener();
  });

const save = vi.fn(async (openAs: OpenAs) => void openAs);
const modal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
// happy-dom does not have the popover of the menu.
HTMLElement.prototype.hidePopover = () => {};
beforeEach(() => {
  width = 1280;
  next.pathname = "/p";
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      const [, rem] = /min-width: (\d+)rem/.exec(query) ?? [];
      return width >= Number(rem) * 16;
    },
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const mounted = vi.fn();
function Content() {
  const [text, setText] = useState("");
  useEffect(() => mounted(), []);
  return (
    <>
      <ItemActions isFirst>
        <button type="button">Verlauf</button>
      </ItemActions>
      <ItemActions>
        <button type="button">Aktionen</button>
      </ItemActions>
      <input
        aria-label="Titel"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </>
  );
}

const onClose = vi.fn();
function show(initial: OpenAs) {
  render(
    <OpenAsProvider initial={initial} save={save}>
      <button type="button">In der Ansicht</button>
      <ItemSheet
        title="Aufgabe"
        head={<a href="/p">Projekt</a>}
        onClose={onClose}
      >
        <Content />
      </ItemSheet>
    </OpenAsProvider>,
  );
  return screen.getByRole<HTMLDialogElement>("dialog", { name: "Aufgabe" });
}
const choose = (name: string) =>
  fireEvent.click(screen.getByRole("menuitemradio", { name, hidden: true }));
const chosen = () =>
  screen
    .getAllByRole("menuitemradio", { hidden: true })
    .filter((item) => item.getAttribute("aria-checked") === "true")
    .map((item) => item.textContent);
const inHead = (root: Element) =>
  [...root.querySelector("header")!.querySelectorAll("a, button")]
    .filter((one) => !one.closest("[popover]"))
    .map((one) => one.getAttribute("aria-label") ?? one.textContent);

describe("ItemSheet", () => {
  it("shows messages itself while it covers those of the app", () => {
    const sheet = show("popup");
    act(() => offerUndo({ text: "Kopiert." }));
    expect(within(sheet).getByText("Kopiert.")).toBeTruthy();
    cleanup();
    expect(within(show("side")).queryByText("Kopiert.")).toBeNull();
    act(() => offerUndo(null));
  });

  it("is what the account chose, with the same head, and modal only over the view", () => {
    for (const [openAs, isModal] of [
      ["side", false],
      ["popup", true],
      ["whole", false],
    ] as const) {
      modal.mockClear();
      const dialog = show(openAs);
      expect(dialog.open).toBe(true);
      expect(dialog.dataset.openAs).toBe(openAs);
      expect(modal).toHaveBeenCalledTimes(isModal ? 1 : 0);
      expect(isItemOver()).toBe(true);
      expect(isItemOver("whole")).toBe(openAs === "whole");
      const actions = ["Verlauf", "Öffnen als", "Aktionen"];
      expect(inHead(dialog)).toEqual(
        openAs === "whole"
          ? ["Schließen", "Projekt", ...actions]
          : ["Projekt", ...actions, "Schließen"],
      );
      cleanup();
      expect(isItemOver()).toBe(false);
    }
  });

  it("changes its shape around the same content and keeps the choice", () => {
    const dialog = show("side");
    const input = screen.getByRole<HTMLInputElement>("textbox");
    fireEvent.change(input, { target: { value: "Halb" } });
    for (const [name, openAs] of [
      ["Pop-up", "popup"],
      ["Vollseite", "whole"],
      ["Seitenleiste", "side"],
    ] as const) {
      choose(name);
      expect(dialog.dataset.openAs).toBe(openAs);
      expect(dialog.open).toBe(true);
      expect(chosen()).toEqual([name]);
      expect(save).toHaveBeenLastCalledWith(openAs);
    }
    expect(screen.getByRole("textbox")).toBe(input);
    expect(input.value).toBe("Halb");
    expect(mounted).toHaveBeenCalledOnce();
    expect(next.router.push).not.toHaveBeenCalled();
    expect(next.router.replace).not.toHaveBeenCalled();
  });

  it("fills a phone whatever was chosen, and keeps the focus on the way there", () => {
    for (const openAs of ["side", "popup", "whole"] as const) {
      const dialog = show(openAs);
      const input = screen.getByRole("textbox");
      input.focus();
      resize(700);
      expect(dialog.dataset.openAs).toBe("sheet");
      expect(document.activeElement).toBe(input);
      resize(1280);
      expect(dialog.dataset.openAs).toBe(openAs);
      expect(document.activeElement).toBe(input);
      cleanup();
    }
    expect(save).not.toHaveBeenCalled();
  });

  it("closes a pop-up with Escape and beside it, a whole page only with its button", () => {
    const dialog = show("popup");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
    choose("Vollseite");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe("ItemPage", () => {
  const page = (initial: OpenAs) => (
    <OpenAsProvider initial={initial} save={save}>
      <ItemPage view="/p" head={<a href="/p">Projekt</a>}>
        <Content />
      </ItemPage>
    </OpenAsProvider>
  );

  it("is a whole page whatever was chosen", () => {
    next.pathname = "/p/aufgaben/1";
    const { container } = render(page("side"));
    expect(inHead(container)).toEqual([
      "Schließen",
      "Projekt",
      "Verlauf",
      "Öffnen als",
      "Aktionen",
    ]);
    expect(chosen()).toEqual(["Vollseite"]);
    choose("Vollseite");
    expect(save).toHaveBeenCalledWith("whole");
    expect(next.router.replace).not.toHaveBeenCalled();
  });

  it("opens again over its view as anything else", () => {
    next.pathname = "/p/aufgaben/1";
    const { rerender } = render(page("side"));
    choose("Pop-up");
    expect(save).toHaveBeenCalledWith("popup");
    expect(next.router.replace).toHaveBeenCalledWith("/p");
    expect(next.router.push).not.toHaveBeenCalled();
    for (const pathname of ["/p", "/p/aufgaben/1", "/p"]) {
      next.pathname = pathname;
      rerender(page("side"));
    }
    expect(next.router.push).toHaveBeenCalledOnce();
    expect(next.router.push).toHaveBeenCalledWith("/p/aufgaben/1", {
      scroll: false,
    });
  });
});

describe("the choice of an account", () => {
  it("goes before what the server says, which otherwise is followed", () => {
    const view = (initial: OpenAs) => (
      <OpenAsProvider initial={initial} save={save}>
        <ItemSheet title="Aufgabe" head={null} onClose={onClose}>
          Inhalt
        </ItemSheet>
      </OpenAsProvider>
    );
    const { rerender } = render(view("side"));
    rerender(view("whole"));
    expect(chosen()).toEqual(["Vollseite"]);
    choose("Pop-up");
    rerender(view("side"));
    expect(chosen()).toEqual(["Pop-up"]);
  });
});

describe("the way back from a history opened over a view", () => {
  it("leads to the view, which then opens the item again", () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    const view = (isHistory: boolean) => (
      <OpenAsProvider initial="popup" save={save}>
        {isHistory ? (
          <HistoryBack href="/p/aufgaben/1" className="">
            Zurück
          </HistoryBack>
        ) : (
          <ItemSheet title="Aufgabe" head={null} onClose={onClose}>
            <HistoryLink href="/p/aufgaben/1/verlauf" />
          </ItemSheet>
        )}
      </OpenAsProvider>
    );
    next.pathname = "/p/aufgaben/1";
    const { rerender } = render(view(false));
    const link = screen.getByRole("link", { name: "Verlauf" });
    // Only what it remembers counts here, there is no page to go to.
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    next.pathname = "/p/aufgaben/1/verlauf";
    rerender(view(true));
    fireEvent.click(screen.getByRole("link", { name: "Zurück" }));
    expect(go).toHaveBeenCalledWith(-2);
    expect(next.router.back).not.toHaveBeenCalled();
    expect(next.router.push).not.toHaveBeenCalled();
    next.pathname = "/w/aufgaben";
    rerender(view(true));
    expect(next.router.push).toHaveBeenCalledExactlyOnceWith("/p/aufgaben/1", {
      scroll: false,
    });
  });
});
