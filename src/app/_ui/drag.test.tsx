// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DragArea, DragHandle, dropIndex, dropOf } from "./drag";

afterEach(() => {
  cleanup();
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
