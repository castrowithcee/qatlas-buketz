import type { Page } from "@playwright/test";
import { expect, hydrated, reload, test } from "./fixtures";
import { saveMark } from "./save-mark";

const FIELD = "Notiz";

const cells = (page: Page) => page.locator(`[data-tip="${FIELD} ändern"]`);
const names = (page: Page) => page.locator('[data-cell$=":titel"]');
const heading = (page: Page, name: string) =>
  page.getByRole("columnheader", { name, exact: true });
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("changes a value by keyboard, and Tab saves it and goes on", async ({
  page,
  member,
}) => {
  const text = `Wert ${member.workspace.name}`;
  member.addTask(`Eins ${member.workspace.name}`);
  member.addTask(`Zwei ${member.workspace.name}`);
  member.addField(FIELD);
  await member.signIn();
  await page.goto(`${member.project.path}?darstellung=tabelle`);
  const cell = cells(page).first();
  const input = page
    .getByRole("form", { name: new RegExp(`^${FIELD} von`) })
    .getByRole("textbox");
  await hydrated(cell);

  await cell.focus();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.type("verworfen");
  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expect(cell).toBeFocused();
  await expect(cell).toContainText("Ohne Wert");

  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press("Tab");
  await expect(input).toBeHidden();
  // The field is the last column, so the next cell is the name below.
  await expect(names(page).nth(1)).toBeFocused();
  await expect(saveMark(cell)).toBeAttached();
  await reload(page);
  await expect(cell).toContainText(text);
});

test("hides a column in its menu and widens another by keyboard", async ({
  page,
  member,
}) => {
  member.addTask(`Aufgabe ${member.workspace.name}`);
  await member.signIn();
  await page.goto(`${member.project.path}?darstellung=tabelle`);
  const trigger = heading(page, "Typ").getByRole("button");
  await hydrated(trigger);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Spalte Typ" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Ausblenden" }).click();
  await expect(heading(page, "Typ")).toHaveCount(0);

  const width = async () =>
    Math.round((await heading(page, "Status").boundingBox())!.width);
  const before = await width();
  await page.getByRole("separator", { name: "Breite von Status" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(width).toBe(before + 16);
  await expect(page).toHaveURL(/breite=status/);
  await reload(page);
  await expect(heading(page, "Status")).toBeVisible();
  await expect(heading(page, "Typ")).toHaveCount(0);
  expect(await width()).toBe(before + 16);
});

test("scrolls the columns beside the name, and never the page", async ({
  page,
  member,
}) => {
  member.addTask(`Aufgabe ${member.workspace.name}`);
  await member.signIn();
  await page.setViewportSize({ width: 1024, height: 760 });
  await page.goto(`${member.project.path}?darstellung=tabelle`);
  const region = page.getByRole("region", { name: "Aufgabentabelle" });
  const left = async () => (await names(page).first().boundingBox())!.x;
  const before = await left();
  await region.evaluate((element) => element.scrollBy(400, 0));
  await expect
    .poll(() => region.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(100);
  expect(Math.abs((await left()) - before)).toBeLessThanOrEqual(1);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test("shows each task with a subline on a phone, and a tap opens it", async ({
  page,
  member,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  const address = member.addTask(title);
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(`${member.project.path}?darstellung=tabelle`);
  const link = names(page).first();
  await expect(link).toContainText("Offen");
  await expect(page.locator('[data-tip="Status ändern"]')).toBeHidden();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await hydrated(link);
  await link.getByText("Offen").click();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
});
