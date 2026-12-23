import { expect, hydrated, test } from "./fixtures";

test("operates the status menu of a task by keyboard", async ({
  page,
  member,
}) => {
  const title = `Menü ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const trigger = page.getByRole("button", { name: `Status von ${title}` });
  const menu = page.getByRole("menu", { name: `Status von ${title}` });
  const entry = (name: string) => menu.getByRole("menuitemradio", { name });
  await hydrated(trigger);

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("In Arbeit")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("Erledigt")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(entry("In Arbeit")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAccessibleName(/Offen/);

  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry("In Arbeit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAccessibleName(/In Arbeit/);

  // What the server holds, not only what the page shows.
  await expect(async () => {
    await page.reload();
    await expect(trigger).toHaveAccessibleName(/In Arbeit/, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
});

test("shows a menu as a sheet on a narrow screen", async ({ page, member }) => {
  const title = `Blatt ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(member.project.path);
  const trigger = page.getByRole("button", { name: `Status von ${title}` });
  const menu = page.getByRole("menu", { name: `Status von ${title}` });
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
  await menu.getByRole("menuitemradio", { name: "In Arbeit" }).click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAccessibleName(/In Arbeit/);
});

test("keeps a menu inside the window at its edge", async ({ page, member }) => {
  const title = `Rand ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const trigger = page.getByRole("button", { name: `Status von ${title}` });
  const menu = page.getByRole("menu", { name: `Status von ${title}` });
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
