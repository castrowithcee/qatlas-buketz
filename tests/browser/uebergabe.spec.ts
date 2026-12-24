import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { choosePlace, expect, hydrated, sql, test } from "./fixtures";

/** A teamspace that the members of the workspace may edit. */
function addTeamspace(workspace: string) {
  const id = randomUUID();
  sql(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${id}', '${workspace}', 'Team');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${id}', '${workspace}', 'teamspace', user_id,
         (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor')
    FROM app.workspace_member WHERE workspace_id = '${workspace}';`);
}

async function openArea(page: Page, workspace: string) {
  await page.goto(`/workspaces/${workspace}/persoenlich`);
  await expect(page).toHaveURL(/\/persoenlich\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname;
}

/** In WebKit the refresh of the page before may interrupt it. */
const goTo = (page: Page, path: string) =>
  expect(async () => {
    await page.goto(path);
  }).toPass();

async function addPage(page: Page, area: string, name: string) {
  await goTo(page, `${area}/seiten/neu`);
  const title = page.getByLabel("Titel", { exact: true });
  await hydrated(title);
  await title.fill(name);
  await title.press("Enter");
  await expect(page).toHaveURL(/\/seiten\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("hands over a page after its preview", async ({ page, member }) => {
  addTeamspace(member.workspace.id);
  await member.signIn();
  const area = await openArea(page, member.workspace.id);
  await addPage(page, area, "Notiz");

  const menu = page
    .getByRole("list", { name: "Seiten" })
    .getByRole("button", { name: "Aktionen für Notiz" });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "Ans Team übergeben" }).click();
  const sheet = page.getByRole("dialog", {
    name: "„Notiz“ ans Team übergeben",
  });
  await choosePlace(sheet, "Teamspace oder Projekt", "Team");
  await sheet.getByRole("button", { name: "Weiter" }).click();
  const preview = sheet.getByRole("region", { name: "Vorschau" });
  await expect(preview).toContainText("1 Seite kommt nach „Team“.");
  await expect(preview).toContainText(
    "Frühere Versionen und Verlauf ziehen mit.",
  );
  await sheet.getByRole("button", { name: "Übergeben" }).click();
  await expect(page).toHaveURL(/\/wissen\/[0-9a-f-]{36}\/seiten\//);
});

test("hands over a project and stays on it", async ({ page, member }) => {
  await member.signIn();
  await openArea(page, member.workspace.id);
  const add = page.getByRole("button", { name: "Anlegen", exact: true });
  await hydrated(add);
  await add.click();
  await page.getByRole("menuitem", { name: "Projekt" }).click();
  const create = page.getByRole("dialog", { name: "Neues Projekt" });
  await create.getByLabel("Name").fill("Gartenhaus");
  await create.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/\/projekte\/[0-9a-f-]{36}$/);
  const project = page.url();

  const menu = page.getByRole("button", {
    name: "Aktionen für Projekt Gartenhaus",
  });
  await hydrated(menu);
  await menu.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Ans Team übergeben" }).click();
  const sheet = page.getByRole("dialog", {
    name: "„Gartenhaus“ ans Team übergeben",
  });
  await expect(
    sheet.getByRole("list", { name: "Gewählte Verwalter" }),
  ).toContainText(member.email);
  await sheet.getByRole("button", { name: "Weiter" }).click();
  await expect(sheet.getByRole("region", { name: "Vorschau" })).toContainText(
    "Die Übergabe ist endgültig.",
  );
  await sheet.getByRole("button", { name: "Übergeben" }).click();
  await expect(sheet).toBeHidden();
  await expect(
    page.getByText("„Gartenhaus“ gehört jetzt dem Team."),
  ).toBeVisible();
  expect(page.url()).toBe(project);
});

test("hands over two pages at once on a phone", async ({ page, member }) => {
  addTeamspace(member.workspace.id);
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 812 });
  const area = await openArea(page, member.workspace.id);
  await addPage(page, area, "Erste");
  await addPage(page, area, "Zweite");

  await goTo(page, area);
  const menu = page.getByRole("button", {
    name: "Aktionen für Persönlicher Bereich",
  });
  await hydrated(menu);
  await menu.click();
  await page
    .getByRole("menuitem", { name: "Mehreres ans Team übergeben" })
    .click();
  const pages = page.getByRole("region", { name: "Seiten" });
  const all = pages.getByRole("checkbox", { name: "Alle auswählen" });
  await hydrated(all);
  await all.check();
  await choosePlace(page, "Teamspace oder Projekt", "Team");
  await pages.getByRole("button", { name: "Vorschau für Seiten" }).click();
  await expect(pages.getByRole("region", { name: "Vorschau" })).toContainText(
    "2 Seiten kommen nach „Team“",
  );
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await pages.getByRole("button", { name: "Seiten übergeben" }).click();
  await expect(
    page.getByText("2 Seiten liegen jetzt in „Team“."),
  ).toBeVisible();
  await expect(pages).toContainText("In deinem Bereich liegen keine Seiten.");
});
