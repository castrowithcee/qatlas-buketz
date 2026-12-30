import { expect, type Page } from "@playwright/test";
import { componentTest } from "./component-page";

// Where the handle of a block stands, on a page of its own. Needs neither the app nor an account.

const field = (page: Page) => page.getByRole("textbox", { name: "Text" });
const handle = (page: Page) =>
  page.getByRole("button", { name: "Baustein verschieben oder ändern" });
const text = (page: Page, name: string) =>
  field(page).getByText(name, { exact: true });
const icons = (page: Page) =>
  field(page).getByRole("button", { name: /Art und Farbe ändern/ });

const test = componentTest("tests/browser/block-handle-page.tsx", (page) =>
  expect(text(page, "Frei")).toBeVisible(),
);

/** How far the handle ends before the text, once it stands beside it and has not covered an icon. */
async function gapBeside(page: Page, name: string) {
  await text(page, name).hover();
  const line = (await text(page, name).boundingBox())!;
  await expect
    .poll(async () => (await handle(page).boundingBox())?.y)
    .toBeCloseTo(line.y, 0);
  const box = (await handle(page).boundingBox())!;
  for (const icon of await icons(page).all()) {
    const { x, y, width, height } = (await icon.boundingBox())!;
    const isCovered =
      box.x < x + width &&
      box.x + box.width > x &&
      box.y < y + height &&
      box.y + box.height > y;
    expect(isCovered, `the handle beside ${name} covers an icon`).toBe(false);
  }
  return { gap: line.x - box.x - box.width, line, box };
}

for (const width of [1280, 390]) {
  test(`stands beside its block and off every icon, ${width} pixels wide`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    // The first block of a callout has its handle outside of it, the next ones stand below the icon.
    const edge = async (index: number) =>
      (await field(page).locator("aside").nth(index).boundingBox())!.x;
    const outer = await gapBeside(page, "Tief innen");
    expect(outer.box.x + outer.box.width).toBeCloseTo(await edge(0), 0);
    for (const name of ["Tief darunter", "Mitte darunter", "Außen darunter"]) {
      expect((await gapBeside(page, name)).gap, name).toBeCloseTo(0, 0);
    }
    // The handle of the only paragraph in it stands outside of the callout, but still in the one around it.
    const inner = await gapBeside(page, "Weiter unten");
    expect(inner.box.x + inner.box.width).toBeCloseTo(await edge(3), 0);

    // Between an item and its handle there is only its bullet.
    for (const name of ["Ebene zwei", "Ebene drei", "Noch zwei", "Danach"]) {
      expect((await gapBeside(page, name)).gap, name).toBeCloseTo(24, 0);
    }
    await gapBeside(page, "Ebene eins");

    // On the way to the handle it stays beside the same block.
    for (const name of [
      ...["Tief innen", "Weiter unten", "Ebene eins", "Links"],
      ...["Zelle", "Mehr"],
    ]) {
      // Away from the text, so that no handle of another block is left.
      await page.mouse.move(2, 2);
      await expect(handle(page)).toHaveCount(0);
      await text(page, name).hover();
      await expect(handle(page)).toBeVisible();
      const line = (await text(page, name).boundingBox())!;
      const box = (await handle(page).boundingBox())!;
      const y = line.y + line.height / 2;
      for (let x = line.x; x > box.x + box.width; x -= 8) {
        await page.mouse.move(x, y);
        // The handle follows the mouse one frame later.
        await page.evaluate(() => new Promise(requestAnimationFrame));
        expect(await handle(page).boundingBox(), name).toEqual(box);
      }
    }
  });
}

test("leaves the icons of nested callouts to click", async ({ page }) => {
  for (const index of [0, 1, 2]) {
    await text(page, "Tief innen").hover();
    await expect(handle(page)).toBeVisible();
    await icons(page).nth(index).click();
    await page.getByRole("menuitemradio", { name: "Kritisch" }).click();
    await expect(field(page).locator('[data-kind="danger"]')).toHaveCount(
      index + 1,
    );
  }
});

test("opens the menu of a nested block and drags it", async ({ page }) => {
  // All of the page is in view.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await text(page, "Tief innen").hover();
  await handle(page).click();
  await page.getByRole("menuitem", { name: "Nach unten verschieben" }).click();
  await expect(field(page)).toHaveText(/Tief darunter\s*Tief innen/);

  const { box } = await gapBeside(page, "Ebene drei");
  const to = (await text(page, "Frei").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 5 });
  await page.mouse.move(to.x + 20, to.y + to.height - 4, { steps: 3 });
  await expect(page.locator("[data-drag-line]")).toBeVisible();
  await page.mouse.up();
  await expect(field(page)).toHaveText(/Frei\s*Ebene drei/);
});

test("works on the block beside it, whatever is selected around it", async ({
  page,
}) => {
  const menu = (name: string) => page.getByRole("menu", { name, exact: true });
  const openBeside = async (name: string) => {
    await text(page, name).hover();
    await handle(page).click();
  };
  // Nobody has clicked into the text yet, which starts with a callout.
  await openBeside("Tief innen");
  await expect(menu("Absatz")).toBeVisible();
  await page.keyboard.press("Escape");

  // The cursor is in the item around it.
  await text(page, "Ebene eins").click();
  await openBeside("Ebene drei");
  await page.getByRole("menuitem", { name: "Löschen" }).click();
  await expect(text(page, "Ebene drei")).toHaveCount(0);
  await expect(text(page, "Ebene eins")).toBeVisible();

  // Several selected blocks stay so.
  await text(page, "Tief innen").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  await openBeside("Tief darunter");
  await expect(menu("2 Bausteine")).toBeVisible();
});
