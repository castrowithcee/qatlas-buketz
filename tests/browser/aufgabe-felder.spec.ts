import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  expect,
  goTo,
  hydrated,
  ownerWithTotp,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";
import { saveMark } from "./save-mark";

/** Lets the account manage a project. */
function manage({ userId }: Member, projectId: string) {
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${projectId}' AND user_id = '${userId}';`,
  );
}

/** A field of the project alone that its tasks always show. Returns its id. */
function addOwnField(
  { workspace, project }: Member,
  name: string,
  position: number,
  type = "text",
) {
  const id = randomUUID();
  sql(`INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES ('${id}', '${workspace.id}', '${project.id}', '${name}', '${type}');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position, always_shown) VALUES ('${workspace.id}', '${project.id}', '${id}', 'task', ${position}, true);`);
  return id;
}

async function openTask(page: Page, path: string) {
  await goTo(page, path);
  const main = page.getByRole("main");
  await hydrated(main.locator('[data-tip="Status ändern"]'));
  return main;
}

const menuOf = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aktionen für ${name}`, exact: true });
const entry = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
/** The fields of one's own in the order the task shows them. */
const fields = (page: Page) =>
  page.locator('[data-drag-list="fields"] [data-control]');

test("corrects a typo in a value without leaving the task", async ({
  page,
  member,
}) => {
  manage(member, member.project.id);
  const field = addOwnField(member, "Gewerk", 1, "single_select");
  sql(
    `INSERT INTO app.field_option (workspace_id, definition_id, name, position, color) VALUES ('${member.workspace.id}', '${field}', 'Elektirk', 1, 'red');`,
  );
  const path = member.addTask(`Tippfehler ${member.workspace.name}`);
  await member.signIn();
  const main = await openTask(page, path);
  const line = main.locator('[data-tip="Gewerk ändern"]');
  await line.click();
  await page.getByRole("option", { name: "Elektirk", exact: true }).click();
  await expect(saveMark(main.locator("[data-control]"))).toBeAttached();

  await menuOf(page, "Gewerk").click();
  await entry(page, "Werte bearbeiten").click();
  const sheet = page.getByRole("dialog", { name: "Werte von „Gewerk“" });
  const value = sheet.getByRole("textbox", { name: "Name von Elektirk" });
  await value.fill("Elektrik");
  await value.press("Enter");
  await expect(
    sheet.getByRole("textbox", { name: "Name von Elektrik" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(line).toContainText("Elektrik");
  await expect(page).toHaveURL(new RegExp(`${path}$`));
});

test("orders fields by dragging and with the keyboard", async ({
  page,
  member,
}) => {
  manage(member, member.project.id);
  const ids = ["Alpha", "Beta", "Gamma"].map((name, at) =>
    addOwnField(member, name, at + 1),
  );
  const path = member.addTask(`Ordnen ${member.workspace.name}`);
  await member.signIn();
  await openTask(page, path);
  await expect(fields(page)).toHaveText([/^Alpha/, /^Beta/, /^Gamma/]);

  const row = (id: string) => page.locator(`[data-drag-item="field.${id}"]`);
  await row(ids[2]!).hover();
  const handle = (await row(ids[2]!)
    .locator("[data-drag-handle]")
    .boundingBox())!;
  const target = (await row(ids[0]!).boundingBox())!;
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(target.x + 40, target.y + 4, { steps: 10 });
  await expect(page.locator("[data-drag-line]")).toBeVisible();
  await page.mouse.up();
  await expect(fields(page)).toHaveText([/^Gamma/, /^Alpha/, /^Beta/]);

  const menu = menuOf(page, "Gamma");
  await menu.focus();
  await page.keyboard.press("Enter");
  // A menu begins at what is chosen in it.
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Immer anzeigen" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entry(page, "Nach unten")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(fields(page)).toHaveText([/^Alpha/, /^Gamma/, /^Beta/]);
  await expect(menu).toBeFocused();
  await reload(page);
  await expect(fields(page)).toHaveText([/^Alpha/, /^Gamma/, /^Beta/]);
});

test("offers the menu of a field on a narrow screen", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  manage(member, member.project.id);
  addOwnField(member, "Alpha", 1);
  addOwnField(member, "Beta", 2);
  const path = member.addTask(`Schmal ${member.workspace.name}`);
  await member.signIn();
  await openTask(page, path);
  await menuOf(page, "Beta").click();
  await entry(page, "Nach oben").click();
  await expect(fields(page)).toHaveText([/^Beta/, /^Alpha/]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("makes a field the standard and takes it over in a second project", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  manage(member, member.project.id);
  const second = member.addProject(`Zweites ${member.workspace.name}`);
  manage(member, second.id);
  addOwnField(member, "Region", 1);
  const first = member.addTask(`Erste ${member.workspace.name}`);
  const other = member.addTask(`Zweite ${member.workspace.name}`, {
    to: [second.id],
  });
  await member.signIn();
  let main = await openTask(page, first);
  await main.locator('[data-tip="Region ändern"]').click();
  const input = main.getByRole("textbox", { name: "Region" });
  await input.fill("Nord");
  await input.press("ControlOrMeta+Enter");
  await expect(saveMark(main.locator("[data-control]"))).toBeAttached();

  await menuOf(page, "Region").click();
  await entry(page, "Als Standard für den Workspace").click();
  const sheet = page.getByRole("dialog", {
    name: "Als Standard für den Workspace",
  });
  await sheet.getByRole("button", { name: "Zum Standard machen" }).click();
  await expect(sheet).toBeHidden();

  main = await openTask(page, other);
  await main.getByRole("button", { name: "Feld", exact: true }).click();
  // Its name goes on with "Neu im Projekt".
  await page.getByRole("option", { name: /^Region/ }).click();
  await expect(menuOf(page, "Region")).toBeVisible();

  main = await openTask(page, first);
  await expect(main.locator('[data-tip="Region ändern"]')).toContainText(
    "Nord",
  );
});

test("takes a field from the project and puts it back where it was", async ({
  page,
  member,
}) => {
  manage(member, member.project.id);
  addOwnField(member, "Alpha", 1);
  const beta = addOwnField(member, "Beta", 2);
  addOwnField(member, "Gamma", 3);
  // One of the workspace loses only its use in the project.
  sql(
    `UPDATE app.field_definition SET project_id = NULL WHERE id = '${beta}';`,
  );
  const path = member.addTask(`Entfernen ${member.workspace.name}`);
  await member.signIn();
  await openTask(page, path);
  for (const name of ["Alpha", "Beta"]) {
    await menuOf(page, name).click();
    await entry(page, "Aus dem Projekt nehmen").click();
    await expect(fields(page)).toHaveCount(2);
    await expect(page.getByText(`${name} (archiviert)`)).toHaveCount(0);
    await page.getByRole("button", { name: "Rückgängig" }).first().click();
    await expect(fields(page)).toHaveText([/^Alpha/, /^Beta/, /^Gamma/]);
  }
});
