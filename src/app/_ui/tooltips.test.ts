// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { showTooltips } from "./tooltips";

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `
    <button data-tip="First"><span>a</span></button>
    <button data-tip="Second">b</button>`;
  stop = showTooltips();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const button = (at: number) => document.querySelectorAll("button")[at]!;
const first = () => button(0);
const second = () => button(1);
const shown = () => document.querySelector(".tip")?.textContent ?? null;

function over(element: Element, pointerType = "mouse") {
  const event = new MouseEvent("pointerover", { bubbles: true });
  element.dispatchEvent(Object.assign(event, { pointerType }));
}

/** Without a browser nothing tells which focus came by the keyboard. */
function focus(element: HTMLElement) {
  vi.spyOn(element, "matches").mockReturnValue(true);
  element.focus();
}

test("shows after a rest of the mouse, and at once for the next one", () => {
  over(first().firstElementChild!);
  expect(shown()).toBeNull();
  vi.advanceTimersByTime(400);
  expect(shown()).toBe("First");
  over(second());
  expect(shown()).toBe("Second");
  over(document.body);
  expect(shown()).toBeNull();
});

test("ignores a finger", () => {
  over(first(), "touch");
  vi.advanceTimersByTime(1000);
  expect(shown()).toBeNull();
});

test("closes by Escape and leaves the key to what is around", () => {
  const outer = vi.fn((event: Event) => event.defaultPrevented);
  document.addEventListener("keydown", outer);
  const escape = () =>
    first().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );

  focus(first());
  expect(shown()).toBe("First");
  escape();
  expect(shown()).toBeNull();
  expect(outer).toHaveReturnedWith(false);
  document.removeEventListener("keydown", outer);
});

test("follows its element when the text changes or it goes away", async () => {
  focus(first());
  first().dataset.tip = "Changed";
  await vi.advanceTimersByTimeAsync(0);
  expect(shown()).toBe("Changed");
  first().remove();
  await vi.advanceTimersByTimeAsync(0);
  expect(shown()).toBeNull();
});
