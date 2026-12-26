// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Heading } from "@/lib/pages/format/html";
import { OUTLINE_PINNED_COOKIE } from "./device-prefs";
import { OutlineButton, OutlineButtonRoom } from "./page-outline-button";
import { OutlineMargin } from "./page-outline-margin";
import {
  OutlineProvider,
  useSetLiveOutline,
  type LiveOutline,
} from "./page-outline-source";

const heading = (id: string, level: number, text: string): Heading => ({
  id: `block-${id}`,
  level,
  text,
});
const THREE = [
  heading("a", 3, "Zweck"),
  heading("b", 4, "Ablauf"),
  heading("c", 3, "Ablauf"),
];
/** Where each heading stands in the window. */
let tops: Record<string, number>;
/** What the text and the outline have together. */
let room: number;
let isStill: boolean;
const scrolled = vi.fn();

beforeEach(() => {
  tops = { "block-a": 100, "block-b": 700, "block-c": 1300 };
  room = 1000;
  isStill = false;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return new DOMRect(0, tops[this.id] ?? 0, 10, 10);
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => room,
  );
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
    options,
  ) {
    scrolled(this.id, options);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly tell: () => void) {}
      observe = () => this.tell();
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: isStill && query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  scrolled.mockClear();
  window.history.replaceState(null, "", "/");
  document.cookie = `${OUTLINE_PINNED_COOKIE}=; Path=/; Max-Age=0`;
});

function show({
  headings = THREE,
  isPinned = false,
  live,
}: {
  headings?: Heading[];
  isPinned?: boolean;
  live?: LiveOutline;
} = {}) {
  function Editor() {
    const set = useSetLiveOutline();
    return <button onClick={() => set(live ?? null)}>Schreiben</button>;
  }
  if (isPinned) document.cookie = `${OUTLINE_PINNED_COOKIE}=1; Path=/`;
  return render(
    <OutlineProvider headings={headings}>
      <OutlineButtonRoom />
      <OutlineButton />
      <Editor />
      <div>
        {headings.map(({ id, text }) =>
          id === "block-c" ? (
            <details key={id}>
              <summary>Mehr</summary>
              <h3 id={id}>{text}</h3>
            </details>
          ) : (
            <h3 key={id} id={id}>
              {text}
            </h3>
          ),
        )}
        <OutlineMargin isPinned={isPinned} />
      </div>
    </OutlineProvider>,
  );
}
const lines = () =>
  screen.getByRole("button", { name: "Inhaltsverzeichnis zeigen" });
const nav = () =>
  screen.getByRole("navigation", { name: "Inhaltsverzeichnis" });
const entries = () => within(nav()).queryAllByRole("link");
const isOpen = () => entries().length > 0;
const frame = () =>
  act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
const currentText = () =>
  nav().querySelector("[aria-current]")?.textContent ?? null;

describe("the outline beside a page", () => {
  it("is not there with fewer than three headings", () => {
    show({ headings: THREE.slice(0, 2) });
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: /Inhalt/ })).toBeNull();
  });

  it("has a line for each heading, indented against the highest level", () => {
    show();
    const widths = [...lines().children].map(
      (it) => (it.firstElementChild as HTMLElement).style.width,
    );
    expect(widths).toEqual(["18px", "12px", "18px"]);
    expect(isOpen()).toBe(false);
  });

  it("opens under the mouse, not under a finger, and closes with Escape", () => {
    show();
    const area = nav().firstElementChild!;
    fireEvent.pointerEnter(area, { pointerType: "touch" });
    expect(isOpen()).toBe(false);
    fireEvent.pointerEnter(area, { pointerType: "mouse" });
    expect(entries().map((it) => it.getAttribute("href"))).toEqual([
      "#block-a",
      "#block-b",
      "#block-c",
    ]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(isOpen()).toBe(false);
    fireEvent.pointerEnter(area, { pointerType: "mouse" });
    fireEvent.pointerLeave(area);
    expect(isOpen()).toBe(false);
  });

  it("is one stop for the keyboard, with the arrow keys inside of it", async () => {
    show();
    await frame();
    act(() => lines().focus());
    expect(entries().map((it) => it.tabIndex)).toEqual([0, -1, -1]);
    fireEvent.click(lines());
    expect(document.activeElement).toBe(entries()[0]);
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    press("ArrowDown");
    expect(document.activeElement).toBe(entries()[1]);
    press("End");
    press("ArrowDown");
    expect(document.activeElement).toBe(entries()[2]);
    press("Escape");
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(lines());
  });

  it("names the section that is being read, and keeps the target of a jump", async () => {
    show({ isPinned: true });
    await frame();
    expect(currentText()).toBe("Zweck");
    tops = { "block-a": -900, "block-b": 10, "block-c": 20 };
    fireEvent.scroll(document);
    await frame();
    // What is in a closed section is not read.
    expect(currentText()).toBe("Ablauf");
    expect(entries()[1]!.getAttribute("aria-current")).toBe("location");

    fireEvent.click(entries()[0]!);
    fireEvent.scroll(document);
    await frame();
    expect(currentText()).toBe("Zweck");
    fireEvent.wheel(document);
    fireEvent.scroll(document);
    await frame();
    expect(entries()[1]!.getAttribute("aria-current")).toBe("location");
  });

  it("jumps to the right one of two with the same text, into a closed section", () => {
    show({ isPinned: true });
    fireEvent.click(entries()[2]!);
    const target = document.getElementById("block-c")!;
    expect(window.location.hash).toBe("#block-c");
    expect(target.closest("details")!.open).toBe(true);
    expect(document.activeElement).toBe(target);
    // It is no stop on the way through the page.
    expect(target.tabIndex).toBe(-1);
    expect(scrolled).toHaveBeenLastCalledWith("block-c", {
      block: "start",
      behavior: "smooth",
    });

    isStill = true;
    fireEvent.click(entries()[0]!);
    expect(scrolled).toHaveBeenLastCalledWith("block-a", {
      block: "start",
      behavior: "auto",
    });
  });

  it("leaves a click that opens another window to the browser", () => {
    show({ isPinned: true });
    document.body.addEventListener("click", (it) => it.preventDefault(), {
      once: true,
    });
    fireEvent.click(entries()[1]!, { ctrlKey: true });
    expect(window.location.hash).toBe("");
  });

  it("opens the closed section that the address leads to", () => {
    window.history.replaceState(null, "", "/#block-c");
    show();
    expect(document.querySelector("details")!.open).toBe(true);
    expect(scrolled).toHaveBeenCalled();
  });

  it("stays as a column on this device once it is pinned", () => {
    show();
    act(() => lines().focus());
    fireEvent.click(screen.getByRole("button", { name: "Anheften" }));
    expect(document.cookie).toContain(`${OUTLINE_PINNED_COOKIE}=1`);
    expect(
      screen.queryByRole("button", { name: "Inhaltsverzeichnis zeigen" }),
    ).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(isOpen()).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Nicht mehr anheften" }),
    );
    expect(document.cookie).toContain(`${OUTLINE_PINNED_COOKIE}=0`);
    expect(lines()).toBeTruthy();
  });

  it("cannot be pinned where no choice of a device counts", () => {
    document.cookie = `${OUTLINE_PINNED_COOKIE}=1; Path=/`;
    render(
      <OutlineProvider headings={THREE}>
        <div>
          <OutlineMargin />
        </div>
      </OutlineProvider>,
    );
    expect(isOpen()).toBe(false);
    act(() => lines().focus());
    expect(isOpen()).toBe(true);
    expect(screen.queryByRole("button", { name: /anheften/i })).toBeNull();
  });

  it("gives way to the lines where there is no room for the column", () => {
    room = 700;
    show({ isPinned: true });
    expect(isOpen()).toBe(false);
    act(() => lines().focus());
    expect(isOpen()).toBe(true);
    expect(screen.queryByRole("button", { name: /anheften/i })).toBeNull();
  });

  it("follows the editor, which puts the cursor there itself", () => {
    const focus = vi.fn(() => true);
    show({
      isPinned: true,
      live: { headings: [...THREE, heading("d", 2, "Neu <b>")], focus },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schreiben" }));
    expect(entries().at(-1)!.textContent).toBe("Neu <b>");
    const before = document.activeElement;
    fireEvent.click(entries()[1]!);
    expect(focus).toHaveBeenCalledWith("block-b");
    expect(document.activeElement).toBe(before);
    expect(scrolled).toHaveBeenLastCalledWith("block-b", expect.anything());
  });
});

describe("the outline on a phone", () => {
  it("opens in a sheet, and a jump closes it before it moves the focus", () => {
    show();
    const button = screen.getByRole("button", { name: "Inhaltsverzeichnis" });
    button.focus();
    fireEvent.click(button);
    const sheet = screen.getByRole("dialog", { name: "Auf dieser Seite" });
    expect(document.activeElement).toBe(
      within(sheet).getByRole("link", { name: "Zweck" }),
    );
    fireEvent.click(within(sheet).getAllByRole("link", { name: "Ablauf" })[1]!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("block-c"));
    expect(window.location.hash).toBe("#block-c");
  });
});
