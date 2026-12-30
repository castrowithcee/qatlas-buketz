import type { Page } from "@playwright/test";
import { headers } from "./board";
import { expect, goTo, hydrated, ownerWithTotp, sql, test } from "./fixtures";
import template from "../../src/lib/templates/built-in/software-project.json";

const windowOf = (page: Page) => page.getByRole("dialog");

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`/api/v1/${path}`, {
    headers: headers(),
    data,
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** Saves a place through the menu in its head. */
async function save(page: Page, kind: "Projekt" | "Teamspace", name: string) {
  const menu = page
    .getByRole("main")
    .getByRole("button", { name: `Aktionen für ${kind} ${name}`, exact: true });
  await hydrated(menu);
  await menu.click();
  await page
    .getByRole("menuitem", { name: "Als Vorlage speichern", exact: true })
    .click();
  const sheet = windowOf(page);
  await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(name);
  await expect(sheet.getByRole("checkbox", { name: "Seiten" })).toBeChecked();
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(
    page.getByText(`„${name}“ steht jetzt bei den Vorlagen.`),
  ).toBeVisible();
}

async function make(page: Page, button: string, name: string) {
  const open = page.getByRole("button", { name: button, exact: true });
  await hydrated(open);
  await open.click();
  await windowOf(page).getByRole("button", { name, exact: true }).click();
  await expect(
    windowOf(page).getByRole("region", { name: "Vorschau" }),
  ).toBeVisible();
  await windowOf(page).getByRole("button", { name: "Anlegen" }).click();
}

test("saves a project and a teamspace as templates and makes new ones of them", async ({
  page,
  member,
}) => {
  // Who saves a template manages the place of the original.
  sql(`UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager')
 WHERE project_id = '${member.project.id}' AND user_id = '${member.userId}';`);
  await member.signIn();
  const workspace = `/workspaces/${member.workspace.id}`;
  const project = member.project.id;
  const task = await post(page, `projects/${project}/tasks`, {
    title: "Dach decken",
  });
  const sub = await post(page, `projects/${project}/tasks`, {
    title: "Ziegel holen",
  });
  sql(`INSERT INTO app.task_parent (task_id, parent_id, workspace_id)
 VALUES ('${sub}', '${task}', '${member.workspace.id}');`);
  await post(page, `projects/${project}/pages`, { title: "Ablauf" });

  await page.goto(member.project.path);
  await save(page, "Projekt", member.project.name);

  await goTo(page, `${workspace}/projekte`);
  await make(page, "Projekt aus Vorlage", member.project.name);
  await expect(page).not.toHaveURL(new RegExp(project));
  await expect(page).toHaveURL(/\/projekte\/[0-9a-f-]{36}/);
  const name = page.getByRole("textbox", { name: "Name des Projekts" });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(member.project.name);
  await expect(page.getByRole("main")).toContainText("Dach decken");

  // The name is its own at every run on one stack.
  const teamspace = `Handbuch ${member.userId.slice(0, 8)}`;
  const space = await post(
    page,
    `workspaces/${member.workspace.id}/teamspaces`,
    {
      name: teamspace,
    },
  );
  await post(page, `teamspaces/${space}/pages`, { title: "Willkommen" });
  await goTo(page, `${workspace}/wissen/${space}`);
  await save(page, "Teamspace", teamspace);
  await goTo(page, `${workspace}/wissen`);
  await make(page, "Teamspace aus Vorlage", teamspace);
  await expect(
    page.getByRole("textbox", { name: "Name des Teamspace" }),
  ).toBeFocused();
  await expect(page.getByRole("main")).toContainText("Willkommen");
});

test("makes a project of a template that comes with the app and switches it off", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  await member.signIn();
  const workspace = `/workspaces/${member.workspace.id}`;
  const { name, parts } = template;
  await page.goto(`${workspace}/projekte`);
  await make(page, "Projekt aus Vorlage", name);
  await expect(
    page.getByRole("textbox", { name: "Name des Projekts" }),
  ).toHaveValue(name);
  await expect(page.getByRole("main")).toContainText(
    parts.find(({ kind }) => kind === "task")!.title,
  );

  await goTo(page, `${workspace}/einstellungen/vorlagen`);
  const its = page
    .getByRole("list", { name: "Mitgelieferte Vorlagen" })
    .getByRole("switch", { name, exact: true });
  await hydrated(its);
  await expect(its).toBeChecked();
  await its.click();
  await expect(its).not.toBeChecked();

  await goTo(page, `${workspace}/projekte`);
  const open = page.getByRole("button", { name: "Projekt aus Vorlage" });
  await hydrated(open);
  await open.click();
  await expect(windowOf(page).getByText("Wird geladen…")).toHaveCount(0);
  await expect(windowOf(page).getByRole("button", { name })).toHaveCount(0);
});
