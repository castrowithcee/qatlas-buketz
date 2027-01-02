import { expect, type Locator, type Page } from "@playwright/test";
import { componentTest } from "./component-page";

const field = (page: Page, name: string) =>
  page.getByRole("textbox", { name, exact: true });
const test = componentTest("tests/browser/focus-look-page.tsx", (page) =>
  expect(field(page, "Titel")).toBeVisible(),
);

/** The colour of the accent, and of the frame and the ring around an element. */
const colorsOf = (element: Locator) =>
  element.evaluate((one) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--accent)";
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const { borderTopColor, outlineColor, outlineStyle } =
      getComputedStyle(one);
    return {
      accent,
      frame: borderTopColor,
      ring: outlineStyle === "none" ? "none" : outlineColor,
    };
  });
async function isQuiet(element: Locator, before: { frame: string }) {
  await expect(element).toBeFocused();
  await expect
    .poll(async () => {
      const { accent, frame, ring } = await colorsOf(element);
      return frame !== before.frame && ![frame, ring].includes(accent);
    })
    .toBe(true);
}
async function isClear(element: Locator) {
  await expect(element).toBeFocused();
  await expect
    .poll(async () => {
      const { accent, ring } = await colorsOf(element);
      return ring === accent;
    })
    .toBe(true);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`marks a field with the accent only for the keyboard, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    for (const name of ["Titel", "Text", "Ruhiger Text", "Frei"]) {
      const one = field(page, name);
      const before = await colorsOf(one);
      await one.click();
      await isQuiet(one, before);
      await page.keyboard.type("a");
      await page.keyboard.press("ArrowLeft");
      await isQuiet(one, before);
    }
    await page.keyboard.press("Shift+Tab");
    const color = page.getByRole("combobox", { name: "Farbe" });
    await isClear(color);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await isClear(field(page, "Text"));

    // Back in it after a choice by pointer.
    const before = await colorsOf(color);
    await color.click();
    const green = page.getByRole("option", { name: "Grün" });
    await expect(green).toBeVisible();
    expect((await colorsOf(color)).frame).not.toBe(before.accent);
    await green.click();
    await isQuiet(color, before);
  });
}

test("keeps the way it is used in a window that opens", async ({ page }) => {
  const open = page.getByRole("button", { name: "Öffnen" });
  const name = field(page, "Name");
  await open.click();
  await expect(name).toBeFocused();
  expect((await colorsOf(name)).ring).not.toBe((await colorsOf(name)).accent);
  await page.keyboard.press("Escape");
  await expect(name).toBeHidden();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await isClear(open);
  await page.keyboard.press("Enter");
  await isClear(name);
});

test("is clear in high contrast, also for a pointer", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await field(page, "Titel").click();
  const { ring } = await colorsOf(field(page, "Titel"));
  expect(ring).not.toBe("none");
  expect(ring).not.toBe("rgba(0, 0, 0, 0)");
});
