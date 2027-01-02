import { devices, type Locator } from "@playwright/test";
import { expect, hydrated, test } from "./fixtures";

test.use({
  viewport: devices["iPhone 13"].viewport,
  isMobile: true,
  hasTouch: true,
});

/** The element itself and every box inside it that scrolls on its own, where wider than itself. */
const overflowing = (root: Locator) =>
  root.evaluate((node) =>
    [node, ...node.querySelectorAll("*")]
      .filter(
        (box) =>
          (box === node ||
            ["auto", "scroll"].includes(getComputedStyle(box).overflowX)) &&
          box.scrollWidth > box.clientWidth,
      )
      .map((box) => `${box.tagName} ${box.scrollWidth} > ${box.clientWidth}`),
  );

test("shows the list and the task sheet without horizontal scrolling", async ({
  page,
  member,
}) => {
  const title = `Sehr langer Titel ${"Donaudampfschifffahrtsgesellschaft".repeat(4)}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = page.getByRole("link", { name: title });
  await expect(link).toBeVisible();
  await hydrated(link);
  expect(await overflowing(page.locator("html"))).toEqual([]);

  await link.click();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  await expect(sheet.getByRole("heading", { name: title })).toBeVisible();
  await expect(page).toHaveURL(/\/aufgaben\/[0-9a-f-]{36}$/);
  expect(await overflowing(sheet)).toEqual([]);
  expect(await overflowing(page.locator("html"))).toEqual([]);
});
