import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, type Member } from "./fixtures";
import { saveMark } from "./save-mark";

/** What the tests of boards do on the drawing surface and over the API. */

export type Element = Record<string, unknown> & { id: string; type: string };

export const headers = () => ({
  Origin: baseUrl,
  "Idempotency-Key": randomUUID(),
});

export const surface = (page: Page, name = "Neues Board") =>
  page.getByRole("region", { name: `Zeichenfläche ${name}` });
export const canvas = (page: Page, name?: string) =>
  surface(page, name).locator("canvas.interactive");
export const saved = (page: Page) => expect(saveMark(page)).toBeAttached();

/** The key for shortcuts on the system that the browser says it runs on. */
export const modifier = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";

/** Creates a board of the project over the API. */
export async function addBoard(page: Page, { project }: Member, name: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/boards`,
    { headers: headers(), data: { name } },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return id;
}

export const contentOf = async (page: Page, id: string) => {
  const response = await page.request.get(`/api/v1/boards/${id}/content`);
  const file = (await response.json()) as { elements: Element[] };
  return { etag: response.headers().etag!, ...file };
};
export const elementsOf = async (page: Page, id: string) =>
  (await contentOf(page, id)).elements;
export const countOf = (page: Page, id: string) =>
  expect.poll(async () => (await elementsOf(page, id)).length);

/** Replaces the content, as an agent does with a whole file. */
export async function replace(page: Page, id: string, elements: object[]) {
  const { etag } = await contentOf(page, id);
  const response = await page.request.put(`/api/v1/boards/${id}/content`, {
    headers: { ...headers(), "If-Match": etag },
    data: { type: "excalidraw", version: 2, elements },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Moves the held pointer as a person does. Excalidraw takes one step per frame, WebKit would get all in one. */
export async function pull(
  page: Page,
  from: [number, number],
  by: [number, number],
) {
  for (let step = 1; step <= 5; step++) {
    await page.mouse.move(
      from[0] + (by[0] * step) / 5,
      from[1] + (by[1] * step) / 5,
    );
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  }
}

/** Draws a rectangle of 150 by 100 pixels, which stays selected. On a wide screen its settings stand on the left. */
export async function draw(page: Page, x: number, y: number, name?: string) {
  const area = canvas(page, name);
  await expect(area).toBeVisible();
  const box = (await area.boundingBox())!;
  await area.click({ position: { x: 20, y: box.height / 2 } });
  await page.keyboard.press("r");
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  await pull(page, [box.x + x, box.y + y], [150, 100]);
  await page.mouse.up();
}
