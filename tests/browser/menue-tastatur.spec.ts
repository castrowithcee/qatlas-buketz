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
