import type { Page } from "@playwright/test";
import { expect, hydrated, reload, test } from "./fixtures";

/** The menu of a task in the list, and the statuses it leads to. */
const menuOf = (page: Page, title: string) => {
  const statuses = page.getByRole("menu", { name: `Status von ${title}` });
  return {
    trigger: page.getByRole("button", { name: `Aktionen für ${title}` }),
    menu: page.getByRole("menu", { name: `Aktionen für ${title}` }),
    toStatus: page.getByRole("menuitem", { name: "Status", exact: true }),
    statuses,
    entry: (name: string) => statuses.getByRole("menuitemradio", { name }),
    shown: page.getByRole("main").locator('[data-tip="Status: In Arbeit"]'),
  };
};

test("operates the menu of a task by keyboard", async ({ page, member }) => {
  const title = `Menü ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const { trigger, menu, toStatus, statuses, entry, shown } = menuOf(
    page,
    title,
  );
  await hydrated(trigger);

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(toStatus).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Zuständig" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("In Arbeit")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("In Prüfung")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(entry("In Arbeit")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(statuses).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(shown).toHaveCount(0);

  // It begins anew.
  await page.keyboard.press("Enter");
  await expect(toStatus).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("In Arbeit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(statuses).toBeHidden();
  await expect(shown).toBeVisible();
  await expect(trigger).toBeFocused();

  // What the server holds, not only what the page shows.
  await expect(async () => {
    await reload(page);
    await expect(shown).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
});

test("shows a menu as a sheet on a narrow screen", async ({ page, member }) => {
  const title = `Blatt ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(member.project.path);
  const { trigger, menu, toStatus, statuses, entry, shown } = menuOf(
    page,
    title,
  );
  await hydrated(trigger);
  await trigger.click();
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(375);
  expect(Math.round(box.y + box.height)).toBe(760);
  // The title is drawn from the name of the menu.
  expect(
    await menu.evaluate((node) => getComputedStyle(node, "::before").content),
  ).toContain(title);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // A tap beside the sheet closes it and reaches nothing behind it.
  const behind = page.getByRole("link", { name: "Dokumentation", exact: true });
  const at = (await behind.boundingBox())!;
  await trigger.click();
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(new URL(page.url()).pathname).toBe(member.project.path);

  await trigger.click();
  await toStatus.click();
  await entry("In Arbeit").click();
  await expect(statuses).toBeHidden();
  await expect(shown).toBeVisible();
});

test("keeps a menu inside the window at its edge", async ({ page, member }) => {
  const title = `Rand ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const { trigger, menu } = menuOf(page, title);
  await hydrated(trigger);
  const at = (await trigger.boundingBox())!;
  // So low and so narrow that there is room neither below nor to the right of the trigger.
  const size = { width: 800, height: Math.ceil(at.y + at.height) + 8 };
  await page.setViewportSize(size);
  await trigger.click();
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
});

test("moves a card of the board and adds one by keyboard", async ({
  page,
  member,
}) => {
  const title = `Karte ${member.workspace.name}`;
  const added = `Neu ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(`${member.project.path}?darstellung=kanban`);
  const column = (name: string) =>
    page.getByRole("region", { name: new RegExp(`^${name} \\d`) });
  const { trigger, toStatus, entry } = menuOf(page, title);
  await hydrated(trigger);

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(toStatus).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    column("In Arbeit").getByRole("link", { name: title }),
  ).toBeVisible();
  await expect(trigger).toBeFocused();

  const add = page.getByRole("link", {
    name: "Aufgabe hinzufügen: In Arbeit",
  });
  await add.focus();
  await page.keyboard.press("Enter");
  const name = page.getByRole("textbox", {
    name: "Name der neuen Aufgabe in „In Arbeit“",
  });
  await expect(name).toBeFocused();
  await name.fill(added);
  await page.keyboard.press("Enter");
  const card = column("In Arbeit").getByRole("link", { name: added });
  // A reload before the answer would take the request back.
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await reload(page);
  await expect(card).toBeVisible();
});
