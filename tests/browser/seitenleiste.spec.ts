import type { Page } from "@playwright/test";
import { expect, hydrated, reload, test } from "./fixtures";

const sidebarOf = (page: Page) =>
  page.getByRole("group", { name: "Seitenleiste" });

test("follows a link into another workspace and keeps it", async ({
  page,
  member,
}) => {
  const other = member.addWorkspace();
  await member.signIn();
  const switcher = (name: string) =>
    sidebarOf(page).getByRole("button", { name, exact: true });

  await page.goto(member.project.path);
  await expect(switcher(member.workspace.name)).toBeVisible();
  await page.goto(other.projectPath);
  await expect(switcher(other.name)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain(other.id);
  await page.goto("/hinweise");
  await expect(switcher(other.name)).toBeVisible();
});

test("creates and renames a project in the sidebar", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  await member.signIn();
  await page.goto(member.project.path);
  const sidebar = sidebarOf(page);
  const add = sidebar.getByRole("button", { name: "Neues Projekt anlegen" });
  const field = sidebar.getByRole("textbox", { name: "Name des Projekts" });
  const link = (name: string) =>
    sidebar.getByRole("link", { name, exact: true });
  const actions = (name: string) =>
    sidebar.getByRole("button", { name: `Aktionen für ${name}`, exact: true });

  await hydrated(add);
  await add.click();
  await expect(page).not.toHaveURL(new RegExp(`${member.project.path}$`));
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Neues Projekt");
  await field.fill(`Angelegt ${run}`);
  await field.press("Enter");
  await expect(field).toBeHidden();
  await expect(link(`Angelegt ${run}`)).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { level: 1, name: `Angelegt ${run}` }),
  ).toBeVisible();

  // The menu of its row, by keyboard alone.
  await actions(`Angelegt ${run}`).focus();
  await page.keyboard.press("Enter");
  const rename = page.getByRole("menuitem", { name: "Umbenennen" });
  await expect(rename).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.type(`Angelegt neu ${run}`);
  await page.keyboard.press("Enter");
  await expect(field).toBeHidden();
  await expect(actions(`Angelegt neu ${run}`)).toBeFocused();

  // What the server holds, not only what the page shows.
  await reload(page);
  await expect(link(`Angelegt neu ${run}`)).toBeVisible();
});

test("keeps width, fold and folded groups over a reload", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(member.project.path);
  const sidebar = sidebarOf(page);
  const grip = page.getByRole("separator", { name: "Breite der Seitenleiste" });
  const group = sidebar.getByRole("button", {
    name: "Projekte auf- oder zuklappen",
  });
  const expand = page.getByRole("button", { name: "Seitenleiste ausklappen" });

  await hydrated(grip);
  await grip.focus();
  await page.keyboard.press("ArrowRight");
  await expect(grip).toHaveAttribute("aria-valuenow", "280");
  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await sidebar
    .getByRole("button", { name: "Seitenleiste einklappen" })
    .click();
  await expect(sidebar).toBeHidden();

  await reload(page);
  await expect(sidebar).toBeHidden();
  await hydrated(expand);
  await expand.click();
  await expect(grip).toHaveAttribute("aria-valuenow", "280");
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(
    sidebar.getByRole("link", { name: member.project.name }),
  ).toHaveCount(0);
});

test("offers a member no administration, but what can be read", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(member.project.path);
  const sidebar = sidebarOf(page);
  const menu = sidebar.getByRole("button", {
    name: `Aktionen für ${member.workspace.name}`,
    exact: true,
  });
  await hydrated(menu);
  await expect(sidebar.getByRole("link", { name: "Verwaltung" })).toHaveCount(
    0,
  );
  await menu.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Gruppen",
    "Felder und Kataloge",
    "Anweisungen",
    "Vorlagen",
    "Export",
    "Link kopieren",
  ]);
  await page.getByRole("menuitem", { name: "Gruppen" }).click();
  await expect(page).toHaveURL(/\/gruppen$/);
  const collapse = sidebar.getByRole("button", {
    name: "Seitenleiste einklappen",
  });
  await hydrated(collapse);
  await collapse.click();
  // The folded sidebar takes its own sign away.
  await expect(
    page.getByText("Nur lesen", { exact: true }).filter({ visible: true }),
  ).toHaveCount(1);
});

test("changes the workspace from Mehr on a phone", async ({ page, member }) => {
  const other = member.addWorkspace();
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(member.project.path);
  const more = page
    .getByRole("list", { name: "Menüleiste" })
    .getByRole("button", { name: /^Mehr/ });
  await hydrated(more);
  await more.click();
  const sheet = page.getByRole("dialog", { name: "Mehr" });
  await sheet.getByRole("button", { name: other.name, exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${other.id}/projekte$`));
});
