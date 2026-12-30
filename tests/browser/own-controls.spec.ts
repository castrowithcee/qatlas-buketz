import { expect, type Page } from "@playwright/test";
import { componentTest } from "./component-page";

const test = componentTest("tests/browser/own-controls-page.tsx", (page) =>
  expect(page.getByRole("checkbox", { name: "An" })).toBeVisible(),
);

const box = (page: Page, name: string) =>
  page.getByRole("checkbox", { name, exact: true });

async function openPicker(page: Page) {
  await page.getByRole("button", { name: "Eigene Farbe wählen" }).click();
  const dialog = page.getByRole("dialog", { name: "Eigene Farbe" });
  await expect(dialog.getByRole("textbox", { name: "Farbwert" })).toBeVisible();
  return dialog;
}

for (const [colorScheme, accent] of [
  ["light", "rgb(47, 95, 208)"],
  ["dark", "rgb(138, 169, 245)"],
] as const) {
  test(`draws checkboxes and radio buttons itself, ${colorScheme}`, async ({
    page,
    browserName,
  }) => {
    await page.emulateMedia({ colorScheme });
    for (const name of ["Aus", "An", "Teilweise", "Gesperrt"]) {
      await expect(box(page, name)).toHaveCSS("appearance", "none");
      await expect(box(page, name)).toHaveCSS("width", "20px");
    }
    await expect(box(page, "Aus")).toHaveCSS("background-image", "none");
    await expect(box(page, "An")).toHaveCSS("background-color", accent);
    await expect(box(page, "An")).toHaveCSS("background-image", /svg/);
    await expect(box(page, "Teilweise")).toHaveCSS(
      "background-image",
      /gradient/,
    );
    await expect(box(page, "Gesperrt")).toHaveCSS("opacity", "0.5");

    const [one, two] = [/Eins/, /Zwei/].map((name) =>
      page.getByRole("radio", { name }),
    );
    await expect(one!).toHaveCSS("border-radius", "50%");
    await expect(one!).toHaveCSS("background-image", /radial-gradient/);
    await expect(two!).toHaveCSS("background-image", "none");
    await one!.focus();
    await page.keyboard.press("ArrowDown");
    await expect(two!).toBeChecked();
    // WebKit does not count a focus that started from a script as :focus-visible.
    if (browserName === "chromium") {
      await expect(two!).toHaveCSS("outline-style", "solid");
    }

    // What is hidden for the eye stays so.
    await expect(page.getByRole("radio", { name: "Liste" })).toHaveCSS(
      "width",
      "1px",
    );
    await expect(page.getByLabel("Zahl")).toHaveCSS("appearance", "textfield");
    await expect(page.locator("html")).toHaveCSS("scrollbar-width", "thin");
  });
}

test("leaves checkboxes to the system with forced colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await expect(box(page, "An")).toHaveCSS("appearance", "auto");
  await expect(page.getByRole("radio", { name: /Eins/ })).toHaveCSS(
    "appearance",
    "auto",
  );
});

test("chooses a color with the keyboard", async ({ page }) => {
  const opener = page.getByRole("button", { name: "Eigene Farbe wählen" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Eigene Farbe" });
  const value = dialog.getByRole("textbox", { name: "Farbwert" });
  await expect(value).toBeVisible();

  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("output")).not.toHaveText("#4a7fe0");

  const hue = dialog.getByRole("slider", { name: /Farbton/ });
  await hue.focus();
  await page.keyboard.press("Home");
  await expect(hue).toHaveValue("0");

  await value.fill("#102a6b");
  await value.press("Enter");
  await expect(page.locator("output")).toHaveText("#102a6b");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("chooses a color with the mouse", async ({ page }) => {
  const dialog = await openPicker(page);
  // The area is the first of the parts.
  const bounds = (await dialog.locator(".h-48").boundingBox())!;
  // At the right edge the color is fully saturated, without any red.
  await page.mouse.click(bounds.x + bounds.width - 1, bounds.y + 96);
  await expect(page.locator("output")).toHaveText(/^#00[0-9a-f]{4}$/);
  // Dragged to the bottom edge it is black, and the hue is kept for the way back.
  await page.mouse.down();
  await page.mouse.move(bounds.x + 96, bounds.y + bounds.height + 20);
  await expect(page.locator("output")).toHaveText("#000000");
  await page.mouse.move(bounds.x + bounds.width + 20, bounds.y + 96);
  await expect(page.locator("output")).toHaveText(/^#00[0-9a-f]{4}$/);
  await page.mouse.up();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
});

for (const [colorScheme, width] of [
  ["light", 1280],
  ["dark", 390],
] as const) {
  test(`keeps the color picker within the window, ${width} wide`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 800 });
    const dialog = await openPicker(page);
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
  });
}
