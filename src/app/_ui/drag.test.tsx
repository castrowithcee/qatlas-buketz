// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DragArea,
  DragHandle,
  dropIndex,
  dropOf,
  dropZone,
  type Drop,
} from "./drag";
import { takeTouch } from "./touch";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const list = (items: string[], more = false) => ({ id: "l", items, more });

describe("the place of a drop", () => {
  it("counts the entries above the pointer", () => {
    expect(dropIndex([20, 60, 100], 5)).toBe(0);
    expect(dropIndex([20, 60, 100], 70)).toBe(2);
    expect(dropIndex([], 70)).toBe(0);
  });

  it("names the entry before it, leaving out the dragged one", () => {
    expect(dropOf(list(["a", "b", "c"]), "a", 2)?.after).toBe("c");
    expect(dropOf(list(["a", "b", "c"]), "c", 0)?.after).toBeNull();
    expect(dropOf(list(["a"]), "x", 1)?.after).toBe("a");
    expect(dropOf(list([]), "x", 0)?.after).toBeNull();
  });

  it("is nothing where the entry already stands", () => {
    expect(dropOf(list(["a", "b", "c"]), "b", 1)).toBeNull();
  });

  it("keeps a newcomer in sight in a list that goes on", () => {
    expect(dropOf(list(["a", "b"], true), "x", 2)?.after).toBe("a");
    expect(dropOf(list(["a", "b"], true), "a", 1)?.after).toBe("b");
  });
});

/** Stacks the lists and their entries, 40 pixels per entry. */
function layout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const rows = [...document.querySelectorAll("[data-drag-item]")];
      const own = this.hasAttribute("data-drag-item")
        ? [this]
        : [...this.querySelectorAll("[data-drag-item]")];
      const top = rows.indexOf(own[0]!) * 40;
      const height = own.length * 40;
      return new DOMRect(0, top, 200, height);
    },
  );
}

function setup(whole?: true) {
  const onDrop = vi.fn();
  render(
    <DragArea onDrop={onDrop}>
      {[
        ["one", ["a", "b"]],
        ["two", ["c"]],
      ].map(([id, items]) => (
        <ul key={id as string} data-drag-list={id} data-drag-whole={whole}>
          {(items as string[]).map((item) => (
            <li key={item} data-drag-item={item}>
              <DragHandle />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      ))}
    </DragArea>,
  );
  layout();
  const handle = screen
    .getByText("a")
    .parentElement!.querySelector("[data-drag-handle]")!;
  return { onDrop, handle };
}

const pointer = { pointerId: 1, button: 0, clientX: 10 };

describe("DragArea in a tree", () => {
  /** a holds a1 and a2, b holds nothing. 40 pixels per row. */
  function tree() {
    const onDrop = vi.fn();
    const node = (id: string, below?: React.ReactNode) => (
      <li key={id} data-drag-item={id}>
        <div data-drag-row>
          <DragHandle />
          <span>{id}</span>
        </div>
        {below}
      </li>
    );
    render(
      <DragArea onDrop={onDrop}>
        <ul data-drag-list="top" data-drag-nest>
          {node(
            "a",
            <div>
              <ul data-drag-list="a" data-drag-nest>
                {node("a1")}
                {node("a2")}
              </ul>
            </div>,
          )}
          {node("b")}
        </ul>
      </DragArea>,
    );
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const rows = [...document.querySelectorAll("[data-drag-row]")];
        const own = this.hasAttribute("data-drag-row")
          ? [this]
          : [...this.querySelectorAll("[data-drag-row]")];
        const left = 12 * (this.closest("ul ul") ? 1 : 0);
        return new DOMRect(
          left,
          rows.indexOf(own[0]!) * 40,
          200 - left,
          own.length * 40,
        );
      },
    );
    return (item: string, clientY: number, clientX = 100) => {
      const handle = screen
        .getByText(item)
        .parentElement!.querySelector("[data-drag-handle]")!;
      const at = { ...pointer, clientX, clientY };
      fireEvent.pointerDown(handle, { ...pointer, clientY: -20 });
      fireEvent.pointerMove(window, at);
      fireEvent.pointerUp(window, at);
      const calls = onDrop.mock.calls.map(([drop]) => drop);
      onDrop.mockClear();
      return calls;
    };
  }

  it("drops between the rows of the innermost list", () => {
    const drop = tree();
    expect(drop("b", 78)).toEqual([{ item: "b", list: "a", after: "a1" }]);
    expect(drop("a2", 2)).toEqual([{ item: "a2", list: "top", after: null }]);
    // Beside the inner list, below the row of a: behind a with all in it.
    expect(drop("a2", 118, 5)).toEqual([
      { item: "a2", list: "top", after: "a" },
    ]);
  });

  it("drops into an entry, but not where it lies already or into itself", () => {
    const drop = tree();
    expect(drop("b", 60)).toEqual([
      { item: "b", list: "a1", after: null, into: true },
    ]);
    expect(drop("a1", 20)).toEqual([]);
    expect(drop("a", 60)).toEqual([]);
    expect(drop("a", 78)).toEqual([]);
  });
});

describe("DragArea", () => {
  it("reports the list and the entry it was dropped behind", () => {
    const { onDrop, handle } = setup();
    fireEvent.pointerDown(handle, { ...pointer, clientY: 10 });
    fireEvent.pointerMove(window, { ...pointer, clientY: 110 });
    expect(document.querySelector("[data-drag-line]")).not.toBeNull();
    fireEvent.pointerUp(window, { ...pointer, clientY: 110 });
    expect(onDrop).toHaveBeenCalledWith({
      item: "a",
      list: "two",
      after: "c",
    });
    expect(document.querySelector("[data-drag-line]")).toBeNull();
  });

  it("takes a list as a whole, and not the one the entry is in", () => {
    const { onDrop, handle } = setup(true);
    fireEvent.pointerDown(handle, { ...pointer, clientY: 10 });
    fireEvent.pointerMove(window, { ...pointer, clientY: 70 });
    expect(document.querySelector("[data-drag-line]")).toBeNull();
    fireEvent.pointerMove(window, { ...pointer, clientY: 110 });
    fireEvent.pointerUp(window, { ...pointer, clientY: 110 });
    expect(onDrop).toHaveBeenCalledExactlyOnceWith({
      item: "a",
      list: "two",
      after: null,
    });
  });

  it("drops nothing beside the area", () => {
    const { onDrop, handle } = setup();
    fireEvent.pointerDown(handle, { ...pointer, clientY: 10 });
    fireEvent.pointerMove(window, { ...pointer, clientX: 300, clientY: 110 });
    fireEvent.pointerUp(window, { ...pointer, clientX: 300, clientY: 110 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("drops nothing after a press without travel or after Escape", () => {
    const { onDrop, handle } = setup();
    fireEvent.pointerDown(handle, { ...pointer, clientY: 10 });
    fireEvent.pointerUp(window, { ...pointer, clientY: 10 });
    fireEvent.pointerDown(handle, { ...pointer, clientY: 10 });
    fireEvent.pointerMove(window, { ...pointer, clientY: 110 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { ...pointer, clientY: 110 });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("is picked up at the handle only", () => {
    const { onDrop } = setup();
    fireEvent.pointerDown(screen.getByText("a"), { ...pointer, clientY: 10 });
    fireEvent.pointerMove(window, { ...pointer, clientY: 110 });
    fireEvent.pointerUp(window, { ...pointer, clientY: 110 });
    expect(onDrop).not.toHaveBeenCalled();
  });
});

it("scrolls a list along that scrolls by itself, once it is full", async () => {
  render(
    <DragArea onDrop={vi.fn()}>
      <div data-drag-scroll>
        <ul data-drag-list="one">
          <li data-drag-item="a">
            <DragHandle />a
          </li>
        </ul>
      </div>
    </DragArea>,
  );
  layout();
  const list = document.querySelector<HTMLElement>("[data-drag-scroll]")!;
  vi.spyOn(document, "elementFromPoint").mockReturnValue(
    list.firstElementChild,
  );
  const inside = vi.spyOn(list, "scrollBy");
  const outside = vi.spyOn(window, "scrollBy");
  const drag = async () => {
    const handle = document.querySelector("[data-drag-handle]")!;
    fireEvent.pointerDown(handle, { ...pointer, clientY: 100 });
    fireEvent.pointerMove(window, { ...pointer, clientY: 10 });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    fireEvent.pointerUp(window, { ...pointer, clientY: 10 });
  };
  await drag();
  expect(inside).not.toHaveBeenCalled();
  expect(outside).toHaveBeenCalledWith(0, -12);
  outside.mockClear();
  vi.spyOn(list, "scrollHeight", "get").mockReturnValue(5_000);
  await drag();
  expect(inside).toHaveBeenCalledWith(0, -12);
  expect(outside).not.toHaveBeenCalled();
});

describe("DragArea with cards", () => {
  function cards() {
    const onDrop = vi.fn();
    const clicked = vi.fn();
    render(
      <DragArea onDrop={onDrop}>
        {["one", "two"].map((id) => (
          <ul key={id} data-drag-list={id} data-drag-whole>
            {id === "one" && (
              <li data-drag-item="a" data-drag-card>
                <a href="#a" onClick={clicked}>
                  a
                </a>
                <button type="button">menu</button>
              </li>
            )}
            {id === "two" && <li data-drag-item="c">c</li>}
          </ul>
        ))}
      </DragArea>,
    );
    layout();
    return { onDrop, clicked, link: screen.getByText("a") };
  }
  const moveTo = (from: Element, clientY: number) => {
    fireEvent.pointerDown(from, { ...pointer, clientY: 10 });
    fireEvent.pointerMove(window, { ...pointer, clientY });
    fireEvent.pointerUp(window, { ...pointer, clientY });
  };

  it("drags a card from anywhere, without the click of its release", () => {
    vi.useFakeTimers();
    const { onDrop, clicked, link } = cards();
    moveTo(link, 60);
    expect(onDrop).toHaveBeenCalledExactlyOnceWith({
      item: "a",
      list: "two",
      after: null,
    });
    fireEvent.click(link);
    expect(clicked).not.toHaveBeenCalled();
    vi.runAllTimers();
    fireEvent.click(link);
    expect(clicked).toHaveBeenCalledOnce();
  });

  it("leaves a press without travel a click, and buttons alone", () => {
    const { onDrop, clicked, link } = cards();
    moveTo(link, 11);
    fireEvent.click(link);
    expect(clicked).toHaveBeenCalledOnce();
    moveTo(screen.getByRole("button"), 60);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("drags an entry only by the part of it that is the card", () => {
    vi.useFakeTimers();
    const onDrop = vi.fn();
    render(
      <DragArea onDrop={onDrop}>
        <ul data-drag-list="one" data-drag-whole>
          <li data-drag-item="a">
            <div data-drag-card>row</div>
            <div>below</div>
          </li>
        </ul>
        <ul data-drag-list="two" data-drag-whole>
          <li data-drag-item="c">c</li>
        </ul>
      </DragArea>,
    );
    layout();
    moveTo(screen.getByText("below"), 60);
    expect(onDrop).not.toHaveBeenCalled();
    moveTo(screen.getByText("row"), 60);
    expect(onDrop).toHaveBeenCalledOnce();
    // Otherwise the next test loses its click.
    vi.runAllTimers();
  });

  it("keeps the browser from dragging the link", () => {
    const { link } = cards();
    expect(fireEvent.dragStart(link)).toBe(false);
    expect(fireEvent.dragStart(screen.getByText("c"))).toBe(true);
  });

  it("lets a finger scroll over a card", () => {
    const { onDrop, link } = cards();
    const finger = { ...pointer, pointerType: "touch", isPrimary: true };
    fireEvent.pointerDown(link, { ...finger, clientY: 10 });
    fireEvent.pointerMove(window, { ...finger, clientY: 60 });
    fireEvent.pointerUp(window, { ...finger, clientY: 60 });
    expect(onDrop).not.toHaveBeenCalled();
  });
});

describe("DragArea beyond itself", () => {
  /** What lies below the pointer is named by the test, each box is 40 pixels high. */
  function setup(label = (drop: Drop): string | null => `nach ${drop.list}`) {
    const onDrop = vi.fn();
    const unfold = vi.fn();
    render(
      <>
        <nav data-testid="nav" style={{ overflowY: "auto" }}>
          <div
            data-testid="shop"
            {...dropZone({ kind: "project", id: "p", name: "Shop" })}
          >
            Shop
          </div>
          <div {...dropZone({ kind: "teamspace", id: "t", name: "Wissen" })}>
            <p {...dropZone({ kind: "page", id: "s", name: "Urlaub" })}>
              <span data-testid="page">Seite</span>
            </p>
            <div data-drag-row>
              <button data-drag-unfold aria-expanded="false" onClick={unfold} />
              <span data-testid="row">Wissen</span>
            </div>
            <ul data-drag-list="t" data-drag-nest>
              <li data-drag-item="x">
                <div data-drag-row data-testid="x">
                  x
                </div>
              </li>
            </ul>
          </div>
          <span data-testid="other">Konto</span>
        </nav>
        <DragArea onDrop={onDrop} label={label}>
          <ul data-drag-list="own">
            <li data-drag-item="a">
              <DragHandle />
              <a href="#a">a</a>
              <span data-drag-menu>
                <button onClick={() => onDrop("menu")}>Aktionen</button>
              </span>
            </li>
          </ul>
        </DragArea>
      </>,
    );
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 200, 40),
    );
    const over = (id: string) =>
      vi
        .spyOn(document, "elementFromPoint")
        .mockReturnValue(screen.getByTestId(id));
    const line = () => document.querySelector("[data-drag-line]");
    return { onDrop, unfold, over, line };
  }
  const handle = () => document.querySelector("[data-drag-handle]")!;
  const at = { ...pointer, clientY: 120 };
  function lift(id: string, over: (id: string) => void, move = at) {
    fireEvent.pointerDown(handle(), { ...pointer, clientY: -20 });
    over(id);
    fireEvent.pointerMove(window, move);
  }

  it("offers a zone as a whole and says there what a drop does", () => {
    const { onDrop, over, line } = setup();
    lift("shop", over);
    expect(line()!.textContent).toBe("nach p");
    fireEvent.pointerUp(window, at);
    expect(onDrop).toHaveBeenCalledExactlyOnceWith({
      item: "a",
      list: "p",
      after: null,
      into: true,
      zone: { kind: "project", id: "p", name: "Shop" },
    });
    expect(line()).toBeNull();
  });

  it("finds the lists in a zone, and nothing outside of one", () => {
    const { onDrop, over, line } = setup();
    lift("x", over);
    fireEvent.pointerUp(window, at);
    const zone = { kind: "teamspace", id: "t", name: "Wissen" };
    expect(onDrop).toHaveBeenLastCalledWith({
      item: "a",
      list: "x",
      after: null,
      into: true,
      zone,
    });
    lift("x", over, { ...at, clientY: 138 });
    fireEvent.pointerUp(window, { ...at, clientY: 138 });
    expect(onDrop).toHaveBeenLastCalledWith({
      item: "a",
      list: "t",
      after: "x",
      zone,
    });
    onDrop.mockClear();
    lift("other", over);
    expect(line()).toBeNull();
    fireEvent.pointerUp(window, at);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("marks and takes nothing that the view refuses", () => {
    const { onDrop, over, line } = setup(({ zone }) =>
      zone?.kind === "project" ? null : "",
    );
    lift("shop", over);
    expect(line()).toBeNull();
    fireEvent.pointerUp(window, at);
    expect(onDrop).not.toHaveBeenCalled();
    lift("row", over);
    expect(line()).not.toBeNull();
    expect(line()!.textContent).toBe("");
  });

  it("asks for the innermost zone that is taken", () => {
    const { onDrop, over, line } = setup(({ zone }) =>
      zone?.kind === "page" ? null : `nach ${zone?.id}`,
    );
    lift("page", over);
    expect(line()!.textContent).toBe("nach t");
    cleanup();
    const inner = setup(({ zone }) => zone!.name);
    lift("page", inner.over);
    expect(inner.line()!.textContent).toBe("Urlaub");
    fireEvent.pointerUp(window, at);
    expect(inner.onDrop).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        list: "s",
        into: true,
        zone: { kind: "page", id: "s", name: "Urlaub" },
      }),
    );
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("opens what is folded after a rest, and scrolls what is below the pointer", () => {
    vi.useFakeTimers();
    const { unfold, over } = setup();
    const nav = screen.getByTestId("nav");
    vi.spyOn(nav, "scrollHeight", "get").mockReturnValue(900);
    const scrolled = vi.spyOn(nav, "scrollBy");
    lift("row", over);
    vi.advanceTimersByTime(400);
    expect(unfold).not.toHaveBeenCalled();
    expect(scrolled).toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(unfold).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    const { length } = scrolled.mock.calls;
    vi.advanceTimersByTime(400);
    expect(scrolled.mock.calls).toHaveLength(length);
  });

  describe("with a finger", () => {
    const touch = { ...at, clientY: 10, pointerType: "touch", isPrimary: true };
    const link = () => screen.getByRole("link");
    const isKept = (kind: string) =>
      !fireEvent(link(), new Event(kind, { bubbles: true, cancelable: true }));

    it("drags once it was held, and neither scrolls nor clicks then", () => {
      vi.useFakeTimers();
      const { onDrop, over, line } = setup();
      fireEvent.pointerDown(link(), touch);
      expect(isKept("touchmove")).toBe(false);
      vi.advanceTimersByTime(500);
      for (const kind of ["touchmove", "contextmenu", "dragstart"]) {
        expect(isKept(kind), kind).toBe(true);
      }
      over("shop");
      fireEvent.pointerMove(window, { ...touch, clientY: 120 });
      expect(line()).not.toBeNull();
      fireEvent.pointerUp(window, { ...touch, clientY: 120 });
      expect(isKept("touchend")).toBe(true);
      vi.runAllTimers();
      expect(onDrop).toHaveBeenCalledOnce();
      expect(onDrop.mock.calls[0]![0]).toMatchObject({ list: "p" });
    });

    it("is not picked up while the finger swipes", () => {
      vi.useFakeTimers();
      const { onDrop } = setup();
      fireEvent.pointerDown(link(), touch);
      expect(takeTouch()).toBe(true);
      vi.advanceTimersByTime(500);
      expect(isKept("touchmove")).toBe(false);
      fireEvent.pointerUp(window, touch);
      vi.runAllTimers();
      expect(onDrop).not.toHaveBeenCalled();
    });

    it("opens the menu when it was held without travel", () => {
      vi.useFakeTimers();
      const { onDrop } = setup();
      fireEvent.pointerDown(link(), touch);
      vi.advanceTimersByTime(500);
      fireEvent.pointerMove(window, { ...touch, clientY: 14 });
      fireEvent.pointerUp(window, { ...touch, clientY: 14 });
      vi.runAllTimers();
      expect(onDrop).toHaveBeenCalledExactlyOnceWith("menu");
    });

    it("is picked up as well where the whole area lies in a dialog", () => {
      vi.useFakeTimers();
      const { onDrop } = setup();
      const dialog = document.createElement("dialog");
      dialog.open = true;
      dialog.append(...document.body.childNodes);
      document.body.append(dialog);
      fireEvent.pointerDown(link(), touch);
      vi.advanceTimersByTime(500);
      fireEvent.pointerUp(window, touch);
      vi.runAllTimers();
      expect(onDrop).toHaveBeenCalledExactlyOnceWith("menu");
      cleanup();
      dialog.remove();
    });

    it("leaves tapping and scrolling to the browser", () => {
      vi.useFakeTimers();
      const { onDrop, over, line } = setup();
      over("shop");
      // A tap.
      expect(fireEvent.pointerDown(link(), touch)).toBe(true);
      fireEvent.pointerUp(window, touch);
      vi.runAllTimers();
      expect(isKept("touchend")).toBe(false);
      // A swipe, and one that the browser has taken over.
      for (const taken of [false, true]) {
        fireEvent.pointerDown(link(), touch);
        if (taken) fireEvent.pointerCancel(window, touch);
        else fireEvent.pointerMove(window, { ...touch, clientY: 30 });
        vi.advanceTimersByTime(500);
        fireEvent.pointerMove(window, { ...touch, clientY: 120 });
        expect(isKept("touchmove")).toBe(false);
        expect(line()).toBeNull();
        fireEvent.pointerUp(window, { ...touch, clientY: 120 });
      }
      // The browser takes over a finger that was held as well.
      fireEvent.pointerDown(link(), touch);
      vi.advanceTimersByTime(500);
      fireEvent.pointerMove(window, { ...touch, clientY: 120 });
      fireEvent.pointerCancel(window, touch);
      fireEvent.pointerUp(window, { ...touch, clientY: 120 });
      vi.runAllTimers();
      expect(onDrop).not.toHaveBeenCalled();
    });
  });
});
