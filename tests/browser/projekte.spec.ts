import type { Locator, Page } from "@playwright/test";
import {
  expect,
  goTo,
  hydrated,
  reload,
  signInByForm,
  sql,
  test,
} from "./fixtures";

const overview = (workspace: { id: string }) =>
  `/workspaces/${workspace.id}/projekte`;
const table = (page: Page) => page.getByRole("table", { name: "Projekte" });
const row = (page: Page, name: string) =>
  table(page).getByRole("row").filter({ hasText: name });
const actions = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name: `Aktionen für Projekt ${name}` });
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

function setStatus(projectId: string, status: string) {
  sql(
    `UPDATE app.project p SET status_id = (SELECT id FROM app.project_status s WHERE s.workspace_id = p.workspace_id AND s.name = '${status}') WHERE p.id = '${projectId}';`,
  );
}

test("opens the overview of the workspace last used after signing in", async ({
  page,
  member,
}) => {
  const other = member.addWorkspace();
  await member.signIn();
  await page.goto(other.projectPath);
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain(other.id);
  // An open page that loses its session leaves for the sign-in and would abort the next navigation.
  await page.goto("about:blank");
  await page.context().clearCookies({ name: "qatlas-one.session_token" });

  await signInByForm(page, member);
  await expect(page).toHaveURL(new RegExp(`${overview(other)}$`));
  await expect(table(page)).toBeVisible();
});

test("adds a project as a new row by keyboard", async ({ page, member }) => {
  const name = `Neu ${member.workspace.name}`;
  const dropped = `Verworfen ${member.workspace.name}`;
  await member.signIn();
  await page.goto(overview(member.workspace));
  const main = page.getByRole("main");
  const add = main.getByRole("button", { name: "Projekt", exact: true });
  const field = main.getByRole("textbox", { name: "Name des neuen Projekts" });

  await hydrated(add);
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await expect(field).toBeHidden();
  await expect(row(page, name)).toBeVisible();

  await add.focus();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.type(dropped);
  await page.keyboard.press("Escape");
  await expect(field).toBeHidden();
  await reload(page);
  await expect(row(page, name)).toBeVisible();
  await expect(row(page, dropped)).toHaveCount(0);
});

test("moves a card by mouse and by menu, but only for who manages it", async ({
  page,
  member,
}) => {
  const name = `Geleitet ${member.workspace.name}`;
  const { id } = member.addProject(name);
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${id}' AND user_id = '${member.userId}';`,
  );
  setStatus(id, "Neu");
  setStatus(member.project.id, "Neu");
  await member.signIn();
  await page.goto(overview(member.workspace));
  const byStatus = page.getByRole("link", { name: /^Nach Stand/ });
  await hydrated(byStatus);
  await byStatus.click();

  const lane = (status: string) =>
    page.getByRole("region", { name: new RegExp(`^${status}`) });
  const card = (status: string, project: string) =>
    lane(status).getByRole("listitem").filter({ hasText: project });
  const handle = (status: string, project: string) =>
    card(status, project).locator("[data-drag-handle]");

  await expect(card("Neu", name)).toBeVisible();
  await hydrated(actions(page.getByRole("main"), name));
  await card("Neu", name).hover();
  const from = (await handle("Neu", name).boundingBox())!;
  const to = (await lane("Im Plan").getByRole("list").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(card("Im Plan", name)).toBeVisible();

  // The same change without dragging.
  await actions(card("Im Plan", name), name).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Umbenennen" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: "Symbol ändern" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitemradio", { name: "Im Plan" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(card("Gefährdet", name)).toBeVisible();
  await reload(page);
  await expect(card("Gefährdet", name)).toBeVisible();

  const other = member.project.name;
  await expect(card("Neu", other)).toBeVisible();
  await expect(handle("Neu", other)).toHaveCount(0);
  await hydrated(actions(card("Neu", other), other));
  await actions(card("Neu", other), other).click();
  await expect(
    page.getByRole("menuitem", { name: "Link kopieren" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Status ändern" }),
  ).toHaveCount(0);
});

test("shares a view in which a guest finds only their own projects", async ({
  page,
  member,
  colleague,
}) => {
  const run = member.workspace.name;
  const [second, third] = [`Zweites ${run}`, `Drittes ${run}`];
  const view = `Sicht ${run}`;
  setStatus(member.project.id, "Neu");
  setStatus(member.addProject(second).id, "Neu");
  setStatus(member.addProject(third).id, "Im Plan");
  colleague.becomeGuest();
  await member.signIn();
  await page.goto(overview(member.workspace));
  const heading = (title: string) =>
    table(page).getByRole("rowheader", { name: title, exact: true });
  const trigger = (name: string) =>
    page.getByRole("button", { name, exact: true });

  await hydrated(trigger("Anzeige"));
  await trigger("Anzeige").click();
  await page.getByRole("menuitemradio", { name: "Status" }).click();
  await page.keyboard.press("Escape");
  await expect(heading("Neu 2")).toBeVisible();
  await trigger("Sortieren").click();
  await page.getByRole("menuitemradio", { name: "Absteigend" }).click();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /^Filter\s*\d*$/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: /^Status/ }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "Neu", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(heading("Im Plan 1")).toHaveCount(0);

  await page
    .getByRole("button", { name: "Als neue Ansicht speichern" })
    .click();
  const field = page.getByRole("textbox", { name: "Name der Ansicht" });
  await expect(field).toBeFocused();
  await field.fill(view);
  await field.press("Enter");
  await expect(field).toBeHidden();
  await page
    .getByRole("button", { name: `Ansicht „${view}“ bearbeiten` })
    .click();
  await page
    .getByRole("menuitem", { name: "Für den Workspace teilen" })
    .click();
  const link = page
    .getByRole("navigation", { name: "Ansichten" })
    .getByRole("link", { name: new RegExp(`^${view}`) });
  await expect(link).toHaveAccessibleName(/geteilt im Workspace/);

  // An open page that loses its session leaves for the sign-in and would abort the next navigation.
  await goTo(page, "about:blank");
  await page.context().clearCookies();
  await colleague.signIn();
  await page.goto(overview(member.workspace));
  await hydrated(trigger("Anzeige"));
  await link.click();
  await expect(heading("Neu 1")).toBeVisible();
  await expect(row(page, member.project.name)).toBeVisible();
  await trigger("Sortieren").click();
  await expect(
    page.getByRole("menuitemradio", { name: "Absteigend" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(row(page, second)).toHaveCount(0);
  await expect(row(page, third)).toHaveCount(0);
});

test("shows rows with a subline and menus as sheets on a phone", async ({
  page,
  member,
}) => {
  const { name } = member.project;
  setStatus(member.project.id, "Neu");
  sql(
    `UPDATE app.project SET target_date = '2999-01-15' WHERE id = '${member.project.id}';`,
  );
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(overview(member.workspace));

  const line = row(page, name);
  await expect(line.getByRole("rowheader")).toContainText("15. Jan. 2999");
  await expect(line.getByRole("cell").filter({ hasText: "Neu" })).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  await hydrated(actions(line, name));
  await actions(line, name).click();
  const menu = page.getByRole("menu", { name: `Aktionen für Projekt ${name}` });
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => {
      const box = (await menu.boundingBox())!;
      return [box.x, box.width, box.y + box.height].map(Math.round);
    })
    .toEqual([0, 375, 760]);
});
