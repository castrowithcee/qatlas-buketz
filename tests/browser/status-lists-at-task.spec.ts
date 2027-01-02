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

// Changing the statuses and types where a task shows them. Both projects begin with the lists of the workspace.

function manage({ userId }: Member, ...projects: string[]) {
  for (const id of projects) {
    sql(
      `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${id}' AND user_id = '${userId}';`,
    );
  }
}

async function openTask(page: Page, path: string) {
  await goTo(page, path);
  await hydrated(trigger(page, "Status"));
}
const trigger = (page: Page, label: string) =>
  page.getByRole("main").locator(`[data-tip="${label} ändern"]`);
const menuOf = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aktionen für ${name}`, exact: true });
const item = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Status bearbeiten" });
const question = (page: Page) =>
  page.getByRole("dialog", { name: "Für wen gilt die Änderung?" });
const newName = (page: Page) =>
  page.getByRole("textbox", { name: "Name des neuen Eintrags" });

/** The names of the statuses that the task can get, in their order. */
async function expectChoices(page: Page, names: string[]) {
  await trigger(page, "Status").click();
  const list = page.getByRole("listbox", { name: "Status" });
  await expect(list.getByRole("option")).toHaveText(names);
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
}
const TEMPLATE = ["Offen", "In Arbeit", "In Prüfung", "Erledigt", "Verworfen"];

/** Name of the status of the task, and whether its list is of a project alone. */
const stored = (path: string) =>
  psql(
    "postgres",
    `SELECT s.name || ' ' || (l.project_id IS NOT NULL) FROM app.task t
       JOIN app.task_status s ON s.id = t.status_id JOIN app.status_list l ON l.id = s.list_id
      WHERE t.id = '${path.split("/").at(-1)}'`,
  );

test("adds Review with two clicks from an open task, for its project alone", async ({
  page,
  member,
}) => {
  const other = member.addProject(`Zweites ${member.workspace.name}`);
  manage(member, member.project.id);
  const path = member.addTask(`Hier ${member.workspace.name}`);
  const beside = member.addTask(`Daneben ${member.workspace.name}`, {
    to: [other.id],
  });
  await member.signIn();
  await openTask(page, path);

  await menuOf(page, "Status").click();
  await item(page, "Hinzufügen").click();
  await expect(newName(page)).toBeFocused();
  // Who does not manage the workspace is not asked, but told.
  await expect(sheetOf(page)).toContainText("eine eigene Liste");
  await page.keyboard.type("Review");
  await page.keyboard.press("Enter");
  await expect(sheetOf(page).getByText("„Review“ angelegt.")).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  await expect(sheetOf(page)).toContainText("Eigene Liste von");
  await sheetOf(page).getByRole("button", { name: "Fertig" }).click();
  await expectChoices(page, [...TEMPLATE, "Review"]);
  expect(stored(path)).toBe("Offen true");

  await trigger(page, "Status").click();
  await page.getByRole("option", { name: "Review", exact: true }).click();
  await expect.poll(() => stored(path)).toBe("Review true");

  await openTask(page, beside);
  // Only the project of this one is not managed.
  await expect(menuOf(page, "Status")).toHaveCount(0);
  await expectChoices(page, TEMPLATE);
});

test("asks whom the first change is for and then goes on for all", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  const other = member.addProject(`Zweites ${member.workspace.name}`);
  manage(member, member.project.id, other.id);
  const path = member.addTask(`Hier ${member.workspace.name}`);
  const beside = member.addTask(`Daneben ${member.workspace.name}`, {
    to: [other.id],
  });
  await member.signIn();
  await openTask(page, path);
  await menuOf(page, "Status").click();
  await item(page, "Hinzufügen").click();
  await newName(page).fill("Abnahme");
  await chooseOption(
    sheetOf(page).getByLabel("Kategorie (bleibt danach fest)"),
    "erledigt",
  );
  await newName(page).press("Enter");

  // Nothing happens without an answer, and what was typed stays.
  await question(page).getByRole("button", { name: "Abbrechen" }).click();
  await expect(sheetOf(page)).toContainText("Nichts hinzugefügt.");
  await expect(newName(page)).toHaveValue("Abnahme");
  await newName(page).press("Enter");
  await question(page)
    .getByRole("button", { name: "Für alle Projekte" })
    .click();
  await expect(sheetOf(page).getByText("„Abnahme“ angelegt.")).toBeVisible();

  // The next ones are not asked about.
  await newName(page).press("Escape");
  const row = (name: string) =>
    sheetOf(page).getByRole("row").filter({ hasText: name });
  await row("In Prüfung").hover();
  await menuOf(page, "In Prüfung").click();
  await item(page, "Nach oben").click();
  await expect(question(page)).toHaveCount(0);
  await expect(sheetOf(page).getByRole("rowheader")).toContainText([
    ...["Offen", "In Prüfung", "In Arbeit"],
  ]);
  await row("Verworfen").hover();
  await menuOf(page, "Verworfen").click();
  await item(page, "Deaktivieren").click();
  await expect(row("Verworfen")).toContainText("deaktiviert");
  await sheetOf(page).getByRole("button", { name: "Fertig" }).click();
  const changed = ["Offen", "In Prüfung", "In Arbeit", "Erledigt", "Abnahme"];
  await expectChoices(page, changed);
  await openTask(page, beside);
  await expectChoices(page, changed);

  // For this project alone the change reaches the copy.
  await menuOf(page, "Status").click();
  await item(page, "Status bearbeiten").click();
  await sheetOf(page)
    .getByRole("button", { name: "Offen", exact: true })
    .click();
  const name = sheetOf(page).getByRole("textbox", { name: "Name" });
  await name.fill("Neu");
  await name.press("Enter");
  await question(page)
    .getByRole("button", { name: "Nur für dieses Projekt" })
    .click();
  await expect(sheetOf(page)).toContainText("Eigene Liste von");
  await expect(row("Neu")).toBeVisible();
  await sheetOf(page).getByRole("button", { name: "Fertig" }).click();
  await expect(trigger(page, "Status")).toContainText("Neu");
  expect(stored(beside)).toBe("Neu true");
  await openTask(page, path);
  await expectChoices(page, changed);
});

test("orders by dragging and recolors on a narrow screen", async ({
  page,
  member,
}) => {
  manage(member, member.project.id);
  const path = member.addTask(`Ordnen ${member.workspace.name}`);
  await member.signIn();
  await openTask(page, path);
  await menuOf(page, "Status").click();
  await item(page, "Status bearbeiten").click();
  const sheet = sheetOf(page);
  const rows = sheet.locator("[data-drag-item]");
  await expect(rows).toHaveCount(5);
  await rows.nth(2).hover();
  const handle = (await rows
    .nth(2)
    .locator("[data-drag-handle]")
    .boundingBox())!;
  const target = (await rows.nth(0).boundingBox())!;
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(target.x + 40, target.y + 4, { steps: 10 });
  await expect(page.locator("[data-drag-line]")).toBeVisible();
  await page.mouse.up();
  await expect(rows).toContainText(["In Prüfung", "Offen", "In Arbeit"]);

  await page.setViewportSize({ width: 375, height: 740 });
  expect(
    await sheet.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
  ).toBe(true);
  await menuOf(page, "Offen").click();
  await page.getByRole("menuitemradio", { name: "Pink" }).click();
  await expect
    .poll(() =>
      psql(
        "postgres",
        `SELECT s.color FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.id = '${path.split("/").at(-1)}'`,
      ),
    )
    .toBe("pink");
});

test("has no menu without the right, also where another project decides", async ({
  page,
  member,
}) => {
  const other = member.addProject(`Zweites ${member.workspace.name}`);
  const path = member.addTask(`Hier ${member.workspace.name}`);
  await member.signIn();
  await openTask(page, path);
  await expect(menuOf(page, "Status")).toHaveCount(0);

  // Managed, but the task was there only later.
  manage(member, other.id);
  const id = path.split("/").at(-1);
  sql(
    `INSERT INTO app.task_project (task_id, project_id, workspace_id, created_at) VALUES ('${id}', '${other.id}', '${member.workspace.id}', now() + interval '1 second');`,
  );
  await openTask(page, `${other.path}/aufgaben/${id}`);
  await expect(menuOf(page, "Status")).toHaveCount(0);

  manage(member, member.project.id);
  await openTask(page, `${other.path}/aufgaben/${id}`);
  await expect(menuOf(page, "Status")).toBeAttached();
});
