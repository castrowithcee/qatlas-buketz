import { expect, type Page } from "@playwright/test";
import { componentTest } from "./component-page";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

const test = componentTest("tests/browser/tooltips-page.tsx", (page) =>
  expect(button(page, "Kopieren")).toBeVisible(),
);

test("shows under the mouse, at once for the neighbour, and not after a press", async ({
  page,
}) => {
  const tip = page.locator(".tip");
  await button(page, "Kopieren").hover();
  await expect(tip).toHaveText("Kopieren");
  await button(page, "Verlauf").hover();
  // Without waiting for the delay again.
  expect(await tip.textContent()).toBe("Verlauf");

  await page.mouse.down();
  await page.mouse.up();
  await expect(tip).toBeHidden();
  await page.mouse.move(1, 300);
  await button(page, "Verlauf").hover();
  await expect(tip).toHaveText("Verlauf");
  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();
});

test("shows for the keyboard, and Escape closes it along with the sheet", async ({
  page,
}) => {
  const tip = page.locator(".tip");
  await page.keyboard.press("Tab");
  await expect(button(page, "Kopieren")).toBeFocused();
  await expect(tip).toHaveText("Kopieren");

  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(tip).toBeHidden();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Blatt" });
  await expect(sheet).toBeVisible();
  await button(page, "Löschen").focus();
  await expect(tip).toHaveText("Löschen");
  // In the top layer, and shown after the sheet, so above it.
  await expect(page.locator(".tip:popover-open")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();
  await expect(sheet).toBeHidden();
});

test("stays within the window at its edge", async ({ page }) => {
  await button(page, "Rand").hover();
  const tip = page.locator(".tip");
  await expect(tip).toBeVisible();
  const box = (await tip.boundingBox())!;
  const anchor = (await button(page, "Rand").boundingBox())!;
  const { width } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(anchor.y);
});

test.describe("on a touch device", () => {
  test.use({ hasTouch: true });

  test("shows nothing", async ({ page }) => {
    await button(page, "Kopieren").tap();
    // Longer than the delay of a mouse.
    await page.waitForTimeout(700);
    await expect(page.locator(".tip")).toHaveCount(0);
  });
});
