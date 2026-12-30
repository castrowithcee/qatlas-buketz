import { expect, type Page } from "@playwright/test";
import { componentTest } from "./component-page";

// A menu whose people come from the server, on a page of its own. Needs neither the app nor an account.

const trigger = (page: Page) => page.locator("[aria-haspopup=menu]");
const item = (page: Page, name: string) =>
  page.getByRole("menuitemradio", { name });

const test = componentTest("tests/browser/people-menu-page.tsx", (page) =>
  expect(trigger(page)).toHaveText("Mia Brandt"),
);

for (const width of [1280, 375]) {
  test(`takes a choice while the people arrive, ${width} pixels wide`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await trigger(page).click();
    const own = item(page, "Eigene Sicht");
    const box = (await own.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.evaluate(() =>
      (window as unknown as { answer(): void }).answer(),
    );
    await expect(item(page, "Omar Aziz")).toBeVisible();
    expect(await own.boundingBox()).toEqual(box);
    await page.mouse.up();
    await expect(trigger(page)).toHaveText("Eigene Sicht");
  });
}
