import type { Page } from "@playwright/test";
import { expect, hydrated, reload, test } from "./fixtures";

/** The trigger in the bar; a second one stands behind the chips of set filters. */
const filterTrigger = (page: Page) =>
  page.getByRole("button", { name: /^Filter\s*\d*$/ }).first();

const priorities = (page: Page) =>
  new URL(page.url()).searchParams.getAll("prioritaet").join(",");

test("opens an old board address and keeps changes as a view", async ({
  page,
  member,
}) => {
  const title = `Karte ${member.workspace.name}`;
  const name = `Sicht ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(`${member.project.path}/board?prioritaet=none`);

  await expect(page).toHaveURL(/darstellung=kanban/);
  expect(priorities(page)).toBe("none");
  const card = page.getByRole("link", { name: title });
  await expect(card).toBeVisible();
  const chip = (values: RegExp) => page.getByRole("button", { name: values });
  await expect(chip(/^Filter Priorität: Keine entfernen$/)).toBeVisible();

  const trigger = filterTrigger(page);
  await hydrated(trigger);
  await trigger.click();
  await page.getByRole("menuitem", { name: /^Priorität/ }).click();
  const menu = page.getByRole("menu", { name: "Filter: Priorität" });
  const value = (label: string) =>
    menu.getByRole("menuitemcheckbox", { name: label, exact: true });
  // One right after the other, without waiting for the page in between.
  await value("Hoch").click();
  await value("Dringend").click();
  await expect(menu).toBeVisible();
  await expect(value("Hoch")).toHaveAttribute("aria-checked", "true");
  await expect(value("Dringend")).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => priorities(page)).toContain("high");
  await expect.poll(() => priorities(page)).toContain("urgent");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await page
    .getByRole("button", { name: "Als neue Ansicht speichern" })
    .click();
  const field = page.getByRole("textbox", { name: "Name der Ansicht" });
  await expect(field).toBeFocused();
  await field.fill(name);
  await field.press("Enter");
  await expect(field).toBeHidden();
  const view = page
    .getByRole("navigation", { name: "Ansichten" })
    .getByRole("link", { name: new RegExp(`^${name}`) });
  await expect(view).toHaveAttribute("aria-current", "page");

  await reload(page);
  await expect(view).toHaveAttribute("aria-current", "page");
  await expect(card).toBeVisible();
  const discard = page.getByRole("link", { name: "Verwerfen" });
  await expect(discard).toBeHidden();
  const remove = chip(/^Filter Priorität: .* entfernen$/);
  await hydrated(remove);
  await remove.click();
  await expect(remove).toBeHidden();
  await discard.click();
  await expect(remove).toBeVisible();
  await expect(discard).toBeHidden();
});

test("operates filter, sorting and display by keyboard", async ({
  page,
  member,
}) => {
  member.addTask(`Tasten ${member.workspace.name}`);
  await member.signIn();
  await page.goto(member.project.path);

  for (const [trigger, name] of [
    [filterTrigger(page), "Filter"],
    [page.getByRole("button", { name: "Sortieren", exact: true }), "Sortieren"],
    [page.getByRole("button", { name: "Anzeige", exact: true }), "Anzeige"],
  ] as const) {
    await hydrated(trigger);
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name, exact: true });
    const focused = menu.locator("button:focus");
    await expect(menu).toBeVisible();
    // From nine entries on a menu begins with its search.
    const search = page.getByRole("searchbox", { name: `${name} durchsuchen` });
    if (await search.isVisible()) {
      await expect(search).toBeFocused();
      await page.keyboard.press("ArrowDown");
    }
    await expect(focused).toHaveCount(1);
    const first = await focused.textContent();
    await page.keyboard.press("ArrowDown");
    await expect(focused).not.toHaveText(first!);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  }
});

test("starts the board high up on a phone", async ({ page, member }) => {
  member.addTask(`Telefon ${member.workspace.name}`);
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(`${member.project.path}?darstellung=kanban`);

  const lane = page.getByRole("region", { name: /^Offen/ });
  await expect(lane).toBeVisible();
  await hydrated(page.getByRole("button", { name: "Anzeige", exact: true }));
  const content = (await page.locator("#inhalt").boundingBox())!;
  const column = (await lane.boundingBox())!;
  expect(column.y - content.y).toBeLessThanOrEqual(200);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test("keeps the views in sight with large text", async ({ page, member }) => {
  await member.signIn();
  await page.goto(member.project.path);
  await hydrated(page.getByRole("button", { name: "Anzeige", exact: true }));
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const views = page.getByRole("navigation", { name: "Ansichten" });
  await expect
    .poll(async () => (await views.boundingBox())!.width)
    .toBeGreaterThan(200);
});
