import type { Page } from "@playwright/test";
import { psql } from "../integration/stack";
import { chooseOption, listOf } from "./choose-option";
import {
  expect,
  goTo,
  hydrated,
  ownerWithTotp,
  sql,
  test,
  type Member,
} from "./fixtures";

// Which lists a project uses, in its settings and when it is made. The member manages the project. Besides the lists of
// the template the workspace has one called Sales.

type Path = { path: string };

function manage({ userId, project }: Member) {
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );
}
/** A further list of statuses of the workspace. */
const addSales = ({ workspace }: Member) =>
  sql(`WITH added AS (INSERT INTO app.status_list (workspace_id, name) VALUES ('${workspace.id}', 'Sales') RETURNING id)
INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done)
  SELECT '${workspace.id}', added.id, e.name, e.position, e.category, e.is_default_done FROM added,
         (VALUES ('Lead', 1, 'open', false), ('Angebot', 2, 'open', false), ('Gewonnen', 3, 'done', true)) AS e (name, position, category, is_default_done);`);

const stored = (task: string) =>
  psql(
    "postgres",
    `SELECT s.name || ' ' || l.name || ' ' || (l.project_id IS NOT NULL) FROM app.task t
       JOIN app.task_status s ON s.id = t.status_id JOIN app.status_list l ON l.id = s.list_id
      WHERE t.id = '${task.split("/").at(-1)}'`,
  );
const control = (page: Page) =>
  page.getByRole("main").getByRole("combobox", { name: "Statusliste" });
const menu = (page: Page) =>
  page.getByRole("button", { name: "Aktionen für Statusliste" });
const item = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const switching = (page: Page) =>
  page.getByRole("dialog", { name: "Statusliste wechseln" });

async function openSettings(page: Page, project: Path) {
  await goTo(page, `${project.path}/einstellungen`);
  await hydrated(control(page));
}

for (const [name, width] of [
  ["desktop", 1280],
  ["phone", 375],
] as const) {
  test(`changes to another list with a say in what becomes of the tasks, ${name}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    manage(member);
    addSales(member);
    const task = member.addTask(`Hier ${member.workspace.name}`);
    await member.signIn();
    await openSettings(page, member.project);
    await expect(control(page)).toContainText("Standard");

    // Nothing happens before it is accepted.
    await chooseOption(control(page), "Sales");
    const target = switching(page).getByRole("combobox", {
      name: "„Offen“ wird zu",
    });
    await expect(target).toContainText("Lead");
    await expect(switching(page)).toContainText("1 Aufgabe");
    expect(
      await switching(page).evaluate(
        (dialog) => dialog.scrollWidth <= dialog.clientWidth,
      ),
    ).toBe(true);
    await switching(page).getByRole("button", { name: "Abbrechen" }).click();
    await expect(switching(page)).toHaveCount(0);
    await expect(control(page)).toContainText("Standard");
    expect(stored(task)).toBe("Offen Standard false");

    await chooseOption(control(page), "Sales");
    await expect(target).toContainText("Lead");
    await target.click();
    // None that would take the task as done.
    await expect((await listOf(target)).getByRole("option")).toHaveText([
      ...["Lead", "Angebot"],
    ]);
    await page.getByRole("option", { name: "Angebot", exact: true }).click();
    await switching(page).getByRole("button", { name: "Übernehmen" }).click();
    await expect(switching(page)).toHaveCount(0);
    await expect(control(page)).toContainText("Sales");
    expect(stored(task)).toBe("Angebot Sales false");
  });
}

test("makes an own list, changes it and makes it the default of the workspace", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  manage(member);
  const task = member.addTask(`Hier ${member.workspace.name}`);
  const other = member.addProject(`Zweites ${member.workspace.name}`);
  const { name } = psqlProject(member.project.id);
  await member.signIn();
  await openSettings(page, member.project);
  await menu(page).click();
  await expect(item(page, "Zum Standard des Workspace machen")).toHaveCount(0);
  await item(page, "Eigene Liste anlegen").click();
  await expect(control(page)).toContainText("Eigene Liste");
  expect(stored(task)).toBe(`Offen ${name} true`);

  await menu(page).click();
  await expect(item(page, "Eigene Liste anlegen")).toHaveCount(0);
  await item(page, "Status bearbeiten").click();
  const sheet = page.getByRole("dialog", { name: "Status bearbeiten" });
  await sheet.getByRole("button", { name: "Hinzufügen" }).click();
  await expect(
    sheet.getByRole("textbox", { name: "Name des neuen Eintrags" }),
  ).toBeFocused();
  await page.keyboard.type("Review");
  await page.keyboard.press("Enter");
  await expect(sheet.getByText("„Review“ angelegt.")).toBeVisible();
  await sheet.getByRole("button", { name: "Fertig" }).click();

  await menu(page).click();
  await item(page, "Zum Standard des Workspace machen").click();
  const question = page.getByRole("dialog", {
    name: "Zum Standard des Workspace machen",
  });
  await expect(question).toContainText("neue Projekte beginnen mit ihr");
  await question.getByLabel("Name der Liste").fill("Team");
  await question.getByRole("button", { name: "Zum Standard machen" }).click();
  await expect(question).toHaveCount(0);
  await expect(control(page)).toContainText("Team");
  await expect(control(page)).not.toContainText("Eigene Liste");
  expect(stored(task)).toBe("Offen Team false");

  // The other project keeps its list, a new one begins with this one without a further click.
  expect(psqlProject(other.id).list).toBe("Standard");
  const fresh = `Neues ${member.workspace.name}`;
  await goTo(page, `/workspaces/${member.workspace.id}/projekte`);
  const add = page.getByRole("button", { name: "Projekt", exact: true });
  await hydrated(add);
  await add.click();
  await page
    .getByRole("textbox", { name: "Name des neuen Projekts" })
    .fill(fresh);
  await page.keyboard.press("Enter");
  await expect.poll(() => listNamed(member, fresh)).toBe("Team");
});

test("begins a project with another list", async ({ page, member }) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  await member.signIn();
  const path = `/workspaces/${member.workspace.id}/projekte`;
  const ways = page.getByRole("button", {
    name: "Weitere Wege, ein Projekt anzulegen",
  });
  await goTo(page, path);
  await expect(
    page.getByRole("button", { name: "Projekt", exact: true }),
  ).toBeVisible();
  await expect(ways).toHaveCount(0);

  addSales(member);
  await goTo(page, path);
  await hydrated(ways);
  await ways.click();
  await item(page, "Mit anderer Liste anlegen").click();
  const sheet = page.getByRole("dialog", {
    name: "Projekt mit anderer Liste anlegen",
  });
  const name = `Kunden ${member.workspace.name}`;
  await sheet.getByLabel("Name").fill(name);
  await expect(sheet.getByLabel("Typenliste")).toHaveCount(0);
  const list = sheet.getByLabel("Statusliste");
  await expect(list).toContainText("Standard");
  await chooseOption(list, "Sales");
  await sheet.getByRole("button", { name: "Projekt anlegen" }).click();
  await expect(page).toHaveURL(/\/projekte\/[0-9a-f-]{36}/);
  expect(listNamed(member, name)).toBe("Sales");
});

test("offers only what the person may do", async ({ page, member }) => {
  await member.signIn();
  await goTo(page, `${member.project.path}/einstellungen`);
  await expect(
    page.getByText("Ändern kann nur, wer das Projekt verwaltet."),
  ).toBeVisible();
  await expect(control(page)).toHaveCount(0);

  // Who manages the project alone cannot give its list to the workspace.
  manage(member);
  await openSettings(page, member.project);
  await menu(page).click();
  await item(page, "Eigene Liste anlegen").click();
  await expect(control(page)).toContainText("Eigene Liste");
  await menu(page).click();
  await expect(item(page, "Status bearbeiten")).toBeVisible();
  await expect(item(page, "Zum Standard des Workspace machen")).toHaveCount(0);
});

/** Name of the project and of the list of statuses that it uses. */
function psqlProject(id: string) {
  const [name, list] = psql(
    "postgres",
    `SELECT p.name || '|' || l.name FROM app.project p JOIN app.status_list l ON l.id = p.status_list_id WHERE p.id = '${id}'`,
  ).split("|");
  return { name, list };
}
function listNamed({ workspace }: Member, project: string) {
  return psql(
    "postgres",
    `SELECT l.name FROM app.project p JOIN app.status_list l ON l.id = p.status_list_id WHERE p.workspace_id = '${workspace.id}' AND p.name = '${project}'`,
  );
}
