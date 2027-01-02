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

// The lists of statuses of a workspace in its catalogs. Besides the one of the template it has one called Sales.

/** A further list of statuses of the workspace, or with `projectId` one that this project has and does not use. */
const addList = ({ workspace }: Member, name: string, projectId?: string) =>
  sql(`WITH added AS (INSERT INTO app.status_list (workspace_id, project_id, name) VALUES ('${workspace.id}', ${projectId ? `'${projectId}'` : "NULL"}, '${name}') RETURNING id)
INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done)
  SELECT '${workspace.id}', added.id, e.name, e.position, e.category, e.is_default_done FROM added,
         (VALUES ('Lead', 1, 'open', false), ('Gewonnen', 2, 'done', true)) AS e (name, position, category, is_default_done);`);

const stored = (task: string) =>
  psql(
    "postgres",
    `SELECT s.name || ' ' || l.name || ' ' || (l.project_id IS NOT NULL) FROM app.task t
       JOIN app.task_status s ON s.id = t.status_id JOIN app.status_list l ON l.id = s.list_id
      WHERE t.id = '${task.split("/").at(-1)}'`,
  );
const lists = ({ workspace }: Member) =>
  psql(
    "postgres",
    `SELECT string_agg(name || CASE WHEN is_default THEN '*' ELSE '' END, ',' ORDER BY name)
       FROM app.status_list WHERE workspace_id = '${workspace.id}' AND project_id IS NULL`,
  );

const statuses = (page: Page) => page.locator("section#statuses");
const menu = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aktionen für Statusliste ${name}` });
const item = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const head = (page: Page, name: string) =>
  statuses(page).getByRole("button", { name: new RegExp(`^${name}\\b`) });
const fitsWidth = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  );

async function openCatalogs(page: Page, { workspace }: Member) {
  await goTo(page, `/workspaces/${workspace.id}/kataloge/status`);
  await hydrated(page.getByRole("button", { name: "Neue Statusliste" }));
}

for (const [name, width] of [
  ["desktop", 1280],
  ["phone", 375],
] as const) {
  test(`makes, renames and chooses the default list, ${name}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await ownerWithTotp(member.userId, member.workspace.id);
    await member.signIn();
    await openCatalogs(page, member);
    // With one list the page is the table alone.
    await expect(menu(page, "Standard")).toHaveCount(0);

    await page.getByRole("button", { name: "Neue Statusliste" }).click();
    const added = page.getByRole("dialog", { name: "Neue Statusliste" });
    await expect(added.getByLabel("Name der Liste")).toBeFocused();
    await added.getByLabel("Name der Liste").fill("Marketing");
    await chooseOption(added.getByLabel("Beginnt mit"), "Kopie von „Standard“");
    await added.getByRole("button", { name: "Liste anlegen" }).click();
    await expect(added).toHaveCount(0);
    await expect(head(page, "Marketing")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(head(page, "Standard")).toContainText("1 Projekt");
    await expect(head(page, "Marketing")).toContainText("0 Projekte");
    expect(await fitsWidth(page)).toBe(true);

    // All of it with the keyboard.
    await menu(page, "Marketing").focus();
    await page.keyboard.press("Enter");
    await expect(item(page, "Umbenennen")).toBeFocused();
    await page.keyboard.press("Enter");
    const rename = page.getByRole("dialog", { name: "Liste umbenennen" });
    await rename.getByLabel("Name der Liste").fill("Sales");
    await page.keyboard.press("Enter");
    await expect(rename).toHaveCount(0);
    await expect(head(page, "Sales")).toBeVisible();

    await menu(page, "Sales").click();
    await item(page, "Zum Standard machen").click();
    await expect(head(page, "Sales")).toContainText("Standard");
    expect(lists(member)).toBe("Sales*,Standard");
  });

  test(`shows the projects of a list and deletes one that is used, ${name}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await ownerWithTotp(member.userId, member.workspace.id);
    const task = member.addTask(`Hier ${member.workspace.name}`);
    const others = Array.from({ length: 8 }, (_, at) =>
      member.addProject(`Nr ${at} ${member.workspace.name}`),
    );
    const there = member.addTask(`Dort ${member.workspace.name}`, {
      to: [others[0]!.id],
    });
    addList(member, "Sales");
    await member.signIn();
    await openCatalogs(page, member);

    await menu(page, "Standard").click();
    await item(page, "Nutzende Projekte zeigen").click();
    const users = page.getByRole("dialog", { name: "Projekte mit „Standard“" });
    await expect(users.getByRole("link")).toHaveCount(9);
    await users
      .getByRole("searchbox", { name: "Projekte durchsuchen" })
      .fill("Nr 3");
    await expect(users.getByRole("link")).toHaveCount(1);
    await expect(users.getByRole("link")).toHaveAttribute(
      "href",
      others[3]!.path,
    );
    await page.keyboard.press("Escape");
    await expect(users).toHaveCount(0);
    await expect(menu(page, "Standard")).toBeFocused();

    await menu(page, "Standard").click();
    await item(page, "Löschen").click();
    const question = page.getByRole("dialog", {
      name: "Liste „Standard“ löschen",
    });
    await expect(question).toContainText("behalten sie als eigene");
    await expect(question).toContainText("Danach ist „Sales“ der Standard");
    await question.getByRole("button", { name: "Abbrechen" }).click();
    expect(lists(member)).toBe("Sales,Standard*");

    await menu(page, "Standard").click();
    await item(page, "Löschen").click();
    await question.getByRole("button", { name: "Löschen" }).click();
    await expect(question).toHaveCount(0);
    await expect(
      statuses(page).getByRole("heading", {
        name: "Eigene Listen von Projekten",
      }),
    ).toBeVisible();
    expect(lists(member)).toBe("Sales*");
    expect(stored(task)).toBe("Offen Standard true");
    expect(stored(there)).toBe("Offen Standard true");
    await expect(
      page.getByRole("link", {
        name: `Einstellungen von ${member.project.name}`,
      }),
    ).toBeVisible();
    expect(await fitsWidth(page)).toBe(true);
  });
}

test("deletes a list that its project has left behind", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  addList(member, "Alt", member.project.id);
  addList(member, "Älter", member.project.id);
  await member.signIn();
  await openCatalogs(page, member);
  await page
    .getByRole("button", {
      name: `Aktionen für eigene Statusliste Alt von ${member.project.name}`,
    })
    .click();
  await item(page, "Löschen").click();
  const question = page.getByRole("dialog", { name: "Liste „Alt“ löschen" });
  await question.getByRole("button", { name: "Löschen" }).click();
  await expect(question).toHaveCount(0);
  await expect(
    statuses(page).getByText(`${member.project.name}: Alt`),
  ).toHaveCount(0);

  // The same in the settings of the project.
  await goTo(page, `${member.project.path}/einstellungen`);
  const actions = page.getByRole("button", {
    name: "Aktionen für Statusliste",
  });
  await hydrated(actions);
  await actions.click();
  await item(page, "Ungenutzte eigene Liste „Älter“ löschen").click();
  const again = page.getByRole("dialog", { name: "Liste „Älter“ löschen" });
  await again.getByRole("button", { name: "Löschen" }).click();
  await expect(again).toHaveCount(0);
  expect(
    psql(
      "postgres",
      `SELECT count(*) FROM app.status_list WHERE project_id = '${member.project.id}'`,
    ),
  ).toBe("0");
});

test("only shows the lists without the right", async ({ page, member }) => {
  addList(member, "Sales");
  await member.signIn();
  await goTo(page, `/workspaces/${member.workspace.id}/kataloge/status`);
  await hydrated(head(page, "Sales"));
  await head(page, "Sales").click();
  await expect(
    statuses(page).getByRole("rowheader", { name: /Lead/ }),
  ).toBeVisible();
  await expect(menu(page, "Sales")).toHaveCount(0);
  await expect(
    statuses(page).getByRole("button", { name: /Aktionen|Neue|Hinzufügen/ }),
  ).toHaveCount(0);
});
