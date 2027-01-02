import type { Page } from "@playwright/test";
import { psql } from "../integration/stack";
import { chooseOption } from "./choose-option";
import {
  expect,
  goTo,
  hydrated,
  ownerWithTotp,
  sql,
  test,
  type Member,
} from "./fixtures";

// Deleting a status where a task shows it and in the catalogs. The project begins with the list of the workspace.

const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Status bearbeiten" });
const deletion = (page: Page, name: string) =>
  page.getByRole("dialog", { name: `„${name}“ löschen` });
const menuOf = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aktionen für ${name}`, exact: true });
const item = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
/** By the button with the name: the category of another one may read the same. */
const row = (page: Page, name: string) =>
  page
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name, exact: true }) });

const manage = ({ userId, project }: Member) =>
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );
const give = ({ workspace }: Member, task: string, name: string) =>
  sql(
    `UPDATE app.task SET status_id = (SELECT id FROM app.task_status WHERE workspace_id = '${workspace.id}' AND name = '${name}') WHERE id = '${task.split("/").at(-1)}';`,
  );
/** Name of the status of the task, and whether it is active. */
const stored = (task: string) =>
  psql(
    "postgres",
    `SELECT s.name || ' ' || s.active FROM app.task t JOIN app.task_status s ON s.id = t.status_id
      WHERE t.id = '${task.split("/").at(-1)}'`,
  );

async function remove(page: Page, name: string) {
  await row(page, name).hover();
  await menuOf(page, name).click();
  await item(page, "Löschen").click();
}

test("deletes a status at an open task, for its project alone", async ({
  page,
  member,
}) => {
  manage(member);
  const path = member.addTask(`Hier ${member.workspace.name}`);
  give(member, path, "In Arbeit");
  await member.signIn();
  await goTo(page, path);
  await hydrated(page.getByRole("main").locator('[data-tip="Status ändern"]'));
  await menuOf(page, "Status").click();
  await item(page, "Status bearbeiten").click();
  const sheet = sheetOf(page);

  // No task has this one: nothing more is asked, and the project has a list for itself now.
  await remove(page, "In Prüfung");
  await expect(row(page, "In Prüfung")).toHaveCount(0);
  await expect(sheet).toContainText("Eigene Liste von");

  await remove(page, "In Arbeit");
  const asked = deletion(page, "In Arbeit");
  await expect(asked).toContainText("1 Aufgabe hat diesen Status.");
  await asked.getByRole("button", { name: "Abbrechen" }).click();
  expect(stored(path)).toBe("In Arbeit true");

  await page.setViewportSize({ width: 375, height: 740 });
  await remove(page, "In Arbeit");
  await chooseOption(asked.getByLabel("Ersetzen durch"), "Offen");
  expect(
    await asked.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
  ).toBe(true);
  await asked.getByRole("button", { name: "Löschen" }).click();
  await expect(asked).toHaveCount(0);
  await expect(row(page, "In Arbeit")).toHaveCount(0);
  expect(stored(path)).toBe("Offen true");

  // Without the last open status and that of the checkbox there is no list.
  await remove(page, "Offen");
  await expect(row(page, "Offen").getByRole("alert")).toContainText(
    "Lege zuerst einen anderen an",
  );
  await remove(page, "Erledigt");
  await expect(row(page, "Erledigt").getByRole("alert")).toContainText(
    "Lege zuerst einen anderen Erledigt-Status fest",
  );
  await sheet.getByRole("button", { name: "Fertig" }).click();
  await expect(
    page.getByRole("main").locator('[data-tip="Status ändern"]'),
  ).toContainText("Offen");
});

test("keeps a status at its tasks in the catalogs", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  const path = member.addTask(`Hier ${member.workspace.name}`);
  give(member, path, "In Prüfung");
  await member.signIn();
  await goTo(page, `/workspaces/${member.workspace.id}/kataloge/status`);
  await hydrated(page.getByRole("button", { name: "Neue Statusliste" }));
  await remove(page, "In Prüfung");
  const asked = deletion(page, "In Prüfung");
  await asked.getByRole("button", { name: "Deaktivieren" }).click();
  await expect(asked).toHaveCount(0);
  await expect(row(page, "In Prüfung")).toContainText("deaktiviert");
  expect(stored(path)).toBe("In Prüfung false");
});
