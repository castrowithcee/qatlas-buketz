// @vitest-environment happy-dom
import { afterEach, beforeAll, expect, it } from "vitest";
import { watchFocusLook } from "./focus-look";

const root = document.documentElement;
const isQuiet = () => root.hasAttribute("data-pointer");
const press = (element: Element, key: string) =>
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
const click = () =>
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));

beforeAll(() => {
  document.body.innerHTML = "<input><textarea></textarea><button></button>";
  watchFocusLook(window);
});
afterEach(() => press(document.body, "Tab"));

it("is clear until a pointer is used, and again with Tab", () => {
  expect(isQuiet()).toBe(false);
  click();
  expect(isQuiet()).toBe(true);
  press(document.body, "Tab");
  expect(isQuiet()).toBe(false);
});

it("stays quiet while somebody writes, and follows the arrows only where they move the focus", () => {
  click();
  for (const key of ["a", "Enter", "Shift", "ArrowLeft"]) {
    press(document.querySelector("input")!, key);
  }
  press(document.querySelector("textarea")!, "ArrowDown");
  expect(isQuiet()).toBe(true);
  press(document.querySelector("button")!, "ArrowDown");
  expect(isQuiet()).toBe(false);
});

it("goes on with the next page", () => {
  click();
  root.removeAttribute("data-pointer");
  watchFocusLook(window);
  expect(isQuiet()).toBe(true);
});
