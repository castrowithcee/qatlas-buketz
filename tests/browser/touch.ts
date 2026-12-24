import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** A finger for the tests of gestures: Playwright itself only taps, so the events are made here. */

export type Point = { x: number; y: number };

export const send = (on: Locator, type: string, ...points: Point[]) => {
  const touches = points.map(({ x, y }, identifier) => ({
    identifier,
    clientX: x,
    clientY: y,
  }));
  return on.dispatchEvent(type, { touches, targetTouches: touches });
};

/** Puts a finger down and moves it in three steps, without lifting it. */
export async function pull(
  on: Locator,
  by: Partial<Point>,
  from: Partial<Point> = {},
) {
  const { x = 0, y = 0 } = by;
  const start = { x: 150, y: 300, ...from };
  await send(on, "touchstart", start);
  for (const part of [0.2, 0.6, 1]) {
    await send(on, "touchmove", {
      x: start.x + x * part,
      y: start.y + y * part,
    });
  }
}
export const lift = (on: Locator) => send(on, "touchend");

export const layer = (page: Page) => page.locator("[data-swipe-layer]");

/** The effects of a page follow its first rendering: tries until the row uncovers something. */
export const uncover = (page: Page, on: Locator, x: number) =>
  expect(async () => {
    await pull(on, { x });
    await expect(layer(page)).toBeVisible({ timeout: 1_000 });
  }).toPass();
