import { expect } from "@playwright/test";
import { componentTest } from "./component-page";

const test = componentTest("tests/browser/block-colors-page.tsx", (page) =>
  expect(
    page.getByRole("button", { name: "Farbe des Knopfs wählen" }),
  ).toBeVisible(),
);

for (const [colorScheme, width] of [
  ["light", 1280],
  ["dark", 390],
] as const) {
  test(`chooses the color of a button, ${width} wide`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 800 });
    const opener = page.getByRole("button", {
      name: "Farbe des Knopfs wählen",
    });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Farbe des Knopfs" });
    const value = dialog.getByRole("textbox", { name: "Farbwert" });
    await value.fill("#102a6b");
    await value.press("Enter");
    await expect(page.locator("output")).toHaveText("#102a6b");
    await expect(page.locator("[data-shown]")).toHaveCSS(
      "background-color",
      "rgb(16, 42, 107)",
    );
    await dialog.getByRole("radio", { name: "Himmelblau" }).check();
    await expect(page.locator("output")).toHaveText("sky");
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
}
