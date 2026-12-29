import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";
import { chooseOption, typePerson } from "./choose-option";
import { saveMark } from "./save-mark";

type Member = {
  userId: string;
  project: { id: string; path: string };
  workspace: { id: string };
};
type Colleague = { userId: string; becomeGuest: () => void };

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** The member manages the project, the colleague is a guest of the workspace without any place. */
function setUp({ userId, project }: Member, colleague: Colleague) {
  sql(`UPDATE app.project_member SET role_id = ${role("project_manager")} WHERE project_id = '${project.id}' AND user_id = '${userId}';
DELETE FROM app.project_member WHERE project_id = '${project.id}' AND user_id = '${colleague.userId}';`);
  colleague.becomeGuest();
}

/** A page of the project with one below it, by their titles. */
async function addPages(
  page: Page,
  { project, workspace }: Member,
  above: string,
  title: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const add = async (title: string, parentId?: string): Promise<string> => {
    const response = await page.request.post(
      `/api/v1/projects/${project.id}/pages`,
      {
        headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
        data: { title, type, content: "Ein Anfang.", parentId },
      },
    );
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  return add(title, await add(above));
}

/** The one in the head, which the tree has as well. */
const menuOf = (page: Page, title: string) =>
  page
    .getByRole("main")
    .locator("header")
    .getByRole("button", { name: `Aktionen für ${title}`, exact: true });
const sheetOf = (page: Page, title: string) =>
  page.getByRole("dialog", { name: `„${title}“ teilen`, exact: true });

test("shares a page with a guest, who edits it until the share ends", async ({
  page,
  browser,
  member,
  colleague,
}) => {
  const run = member.workspace.id.slice(0, 8);
  const above = `Kunden ${run}`;
  const title = `Angebot ${run}`;
  setUp(member, colleague);
  await member.signIn();
  const id = await addPages(page, member, above, title);
  const path = `${member.project.path}/dokumentation/${id}`;
  await page.goto(path);
  await expect(field(page)).toContainText("Ein Anfang.");

  // By keyboard alone.
  const menu = menuOf(page, title);
  const sheet = sheetOf(page, title);
  async function openSheet() {
    await menu.focus();
    await page.keyboard.press("Enter");
    await page
      .getByRole("menuitem", { name: "Teilen", exact: true })
      .press("Enter");
    await expect(sheet).toBeVisible();
  }
  const list = sheet.getByRole("list", { name: "Zugriff" });
  await hydrated(menu);
  await openSheet();
  const who = sheet.getByRole("combobox", {
    name: "Person oder Gruppe",
  });
  await chooseOption(
    sheet.getByRole("combobox", { name: "Rolle", exact: true }),
    "Bearbeiter",
  );
  await typePerson(who, colleague.name);
  await sheet
    .getByRole("button", { name: "Einladen", exact: true })
    .press("Enter");
  await expect(list).toContainText(colleague.name);
  await expect(who).toHaveText("Person oder Gruppe suchen");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const theirs = await context.newPage();
    // Without any place the shared pages are where the app begins.
    await theirs.goto("/");
    await expect(theirs).toHaveURL(/\/geteilt$/);
    await expect(
      theirs
        .getByRole("list", { name: "Mit mir geteilte Seiten" })
        .getByRole("link", { name: title }),
    ).toBeVisible();
    const search = theirs
      .getByRole("group", { name: "Seitenleiste" })
      .getByRole("link", { name: /^Suchen/ });
    await hydrated(search);
    await search.focus();
    await theirs.keyboard.press("Control+k");
    const dialog = theirs.getByRole("dialog", { name: "Suchen", exact: true });
    const term = dialog.getByRole("combobox", { name: "Alles durchsuchen" });
    await expect(term).toBeFocused();
    // The index follows a new page after a moment. Before the first answer to the title the page is
    // there as the one changed last, without a mark, and Enter does nothing yet.
    await expect(async () => {
      await term.fill("");
      await term.fill(title);
      await expect(
        dialog.getByRole("option").locator("mark").first(),
      ).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await term.focus();
    await theirs.keyboard.press("Enter");
    const heading = theirs.getByRole("heading", { name: title, exact: true });
    await expect(heading).toBeVisible();
    await expect(field(theirs)).toContainText("Ein Anfang.");
    for (const hidden of [
      member.project.name,
      member.project.id,
      above,
      "Kunden",
    ]) {
      expect(await theirs.content()).not.toContain(hidden);
    }
    await expect(theirs.getByRole("link", { name: "Verlauf" })).toHaveCount(0);

    await field(theirs).getByText("Ein Anfang.").click();
    await theirs.keyboard.press("End");
    await theirs.keyboard.type(" Vom Gast ergänzt.");
    await expect(saveMark(theirs)).toBeAttached();
    await expect(field(page)).toContainText("Vom Gast ergänzt.");

    await openSheet();
    await sheet
      .getByRole("button", { name: `${colleague.name} den Zugriff entziehen` })
      .press("Enter");
    await page
      .getByRole("dialog", { name: "Zugriff entziehen", exact: true })
      .getByRole("button", { name: "Zugriff entziehen", exact: true })
      .press("Enter");
    await expect(sheet.getByText("Zugriff entzogen.")).toBeVisible();
    await expect(list).not.toContainText(colleague.name);

    // The open page goes without anybody touching it.
    await expect(heading).toHaveCount(0);
    await expect(field(theirs)).toHaveCount(0);
    await expect(
      theirs.getByText(/hast keinen Zugriff auf ihren Inhalt/),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("fits a phone, for who shares and for who reads", async ({
  page,
  browser,
  member,
  colleague,
}) => {
  const run = member.workspace.id.slice(0, 8);
  const title = `Preisliste ${run}`;
  setUp(member, colleague);
  await member.signIn();
  const id = await addPages(page, member, `Kunden ${run}`, title);
  sql(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, subpages, created_by) VALUES
  (gen_random_uuid(), '${id}', '${member.project.id}', '${member.workspace.id}', '${colleague.userId}', ${role("project_viewer")}, true, '${member.userId}');`);
  const phone = { width: 375, height: 760 };
  await page.setViewportSize(phone);
  await page.goto(`${member.project.path}/dokumentation/${id}`);
  await expect(field(page)).toContainText("Ein Anfang.");
  await hydrated(menuOf(page, title));
  await menuOf(page, title).click();
  await page.getByRole("menuitem", { name: "Teilen", exact: true }).click();
  const sheet = sheetOf(page, title);
  await expect(sheet.getByRole("list", { name: "Zugriff" })).toContainText(
    colleague.name,
  );
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(
    await sheet.evaluate((dialog) =>
      [...dialog.children].some((part) => part.scrollWidth > part.clientWidth),
    ),
  ).toBe(false);

  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: phone,
  });
  try {
    await colleague.signIn(context);
    const theirs = await context.newPage();
    await theirs.goto(`/workspaces/${member.workspace.id}/geteilt/${id}`);
    await expect(
      theirs.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(theirs.getByText("Ein Anfang.")).toBeVisible();
    await expect(field(theirs)).toHaveCount(0);
    expect(await overflow(theirs)).toBeLessThanOrEqual(0);

    // Below Wissen in the bar, where nobody is told to wait for a teamspace.
    const knowledge = await openBeside(
      theirs,
      `/workspaces/${member.workspace.id}/wissen`,
    );
    await expect(knowledge.getByRole("link", { name: title })).toBeVisible();
    await expect(knowledge.getByText(/noch keine Teamspaces/)).toHaveCount(0);
    expect(await overflow(knowledge)).toBeLessThanOrEqual(0);
  } finally {
    await context.close();
  }
});
