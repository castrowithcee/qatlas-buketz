import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, hydrated, sql, test, type Member } from "./fixtures";
import { hearing, holdPages, noteHearing } from "./held-pages";

const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 800 };
const TASK_URL = /\/aufgaben\/[0-9a-f-]{36}$/;

type Shape = "side" | "popup" | "whole" | "sheet";

const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Aufgabe", exact: true });
/** What stands for the task while it loads. */
const aheadOf = (page: Page) => sheetOf(page).locator('[aria-busy="true"]');
const linkTo = (page: Page, title: string) =>
  page.getByRole("main").getByRole("link", { name: title }).first();
const titleIn = (page: Page, title: string) =>
  sheetOf(page).getByRole("heading", { name: title, exact: true });

/** A phone has one way only. */
const prefer = (userId: string, shape: Shape) =>
  shape !== "sheet" &&
  sql(
    `INSERT INTO app.account_open_as (account_id, open_as) VALUES ('${userId}', '${shape}') ON CONFLICT (account_id) DO UPDATE SET open_as = excluded.open_as;`,
  );

/** Opens the view and keeps back everything that follows. */
async function holdAt(page: Page, path: string, title: string) {
  await page.goto(path);
  await hydrated(linkTo(page, title));
  await hearing(page);
  return holdPages(page);
}

test.beforeEach(({ page }) => noteHearing(page));

for (const [view, query, shapes] of [
  ["the list", "", ["side", "popup", "whole", "sheet"]],
  ["the board", "?darstellung=kanban", ["popup", "sheet"]],
  ["the table", "?darstellung=tabelle", ["whole", "sheet"]],
  ["the calendar", "?darstellung=kalender&monat=2031-03", ["side", "popup"]],
  ["the chart", "?darstellung=gantt&gruppe=keine", ["popup", "sheet"]],
  ["the own tasks", null, ["side", "sheet"]],
  ["the search", undefined, ["whole", "sheet"]],
] as const) {
  test(`opens a task of ${view} before its answer`, async ({
    page,
    member,
  }) => {
    const title = `Fundament ${member.workspace.name}`;
    const address = member.addTask(title, { own: true });
    sql(
      `UPDATE app.task SET deadline_date = '2031-03-04' WHERE workspace_id = '${member.workspace.id}';`,
    );
    await member.signIn();
    const path =
      query === null
        ? `/workspaces/${member.workspace.id}/aufgaben`
        : query === undefined
          ? "/suche?q=Fundament"
          : member.project.path + query;
    for (const shape of shapes) {
      await test.step(shape, async () => {
        prefer(member.userId, shape);
        await page.setViewportSize(shape === "sheet" ? PHONE : WIDE);
        const pages = await holdAt(page, path, title);

        await linkTo(page, title).click();
        const sheet = sheetOf(page);
        await expect(titleIn(page, title)).toBeVisible();
        await expect(aheadOf(page)).toBeVisible();
        await expect(sheet).toHaveAttribute("data-open-as", shape);
        if (query !== undefined) {
          await expect(
            aheadOf(page).getByText("Offen", { exact: true }),
          ).toBeVisible();
          await expect(aheadOf(page).getByText("04.03.2031")).toBeVisible();
        }
        await expect(aheadOf(page).getByRole("button")).toHaveCount(0);
        await expect(sheet).toBeFocused();
        expect(page.url()).not.toMatch(TASK_URL);
        await sheet.evaluate((node) => Object.assign(node, { isFirst: true }));
        const before = (await titleIn(page, title).boundingBox())!;
        pages.release();

        await expect(
          sheet.getByRole("button", { name: title, exact: true }),
        ).toBeVisible();
        await expect(aheadOf(page)).toHaveCount(0);
        expect(await sheet.evaluate((node) => "isFirst" in node)).toBe(true);
        if (query !== undefined) {
          const { x, y } = (await titleIn(page, title).boundingBox())!;
          expect(x).toBeCloseTo(before.x, 0);
          expect(y).toBeCloseTo(before.y, 0);
        }
        await pages.end(new RegExp(`${address}$`));
      });
    }
  });
}

test("shows only the task that was chosen last, and gives the open one back", async ({
  page,
  member,
}) => {
  const [first, second] = ["Fundament", "Mauerwerk"];
  const addresses = [first, second].map((title) => member.addTask(title));
  await member.signIn();
  const pages = await holdAt(page, member.project.path, first);
  await linkTo(page, first).click();
  await expect(titleIn(page, first)).toBeVisible();
  await linkTo(page, second).click();
  await expect(titleIn(page, second)).toBeVisible();
  await expect(titleIn(page, first)).toHaveCount(0);
  pages.release();
  const comment = sheetOf(page).getByRole("textbox", {
    name: "Neuer Kommentar",
  });
  await expect(comment).toHaveAttribute("contenteditable", "true");
  await expect(titleIn(page, second)).toBeVisible();
  await comment.fill("Halb fertig");
  await pages.end(new RegExp(`${addresses[1]}$`));

  const again = await holdPages(page);
  await linkTo(page, first).click();
  await expect(titleIn(page, first)).toBeVisible();
  await expect(titleIn(page, second)).toHaveCount(0);
  await linkTo(page, second).click();
  await expect(aheadOf(page)).toHaveCount(0);
  await expect(titleIn(page, second)).toBeVisible();
  again.release();
  // Long enough for the answer that nobody waits for any more.
  await page.waitForTimeout(1_000);
  await expect(titleIn(page, second)).toBeVisible();
  await expect(comment).toHaveText("Halb fertig");
  await expect(linkTo(page, first)).toBeVisible();
  await again.end(new RegExp(`${addresses[1]}$`));

  // Both stood in the place of one.
  await page.goBack();
  await expect(sheetOf(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
});

for (const shape of ["side", "popup", "whole", "sheet"] as const) {
  test(`closes a task that is still loading as ${shape}`, async ({
    page,
    member,
  }) => {
    const title = "Fundament";
    member.addTask(title);
    prefer(member.userId, shape);
    await member.signIn();
    await page.setViewportSize(shape === "sheet" ? PHONE : WIDE);
    const filter = "?blockiert=nein";
    const pages = await holdAt(page, member.project.path + filter, title);
    const link = linkTo(page, title);
    const entries = await page.evaluate(() => window.history.length);
    const closings = [
      () =>
        sheetOf(page)
          .getByRole("button", { name: "Schließen", exact: true })
          .click(),
      // A page does not close with Escape.
      ...(shape === "whole" ? [] : [() => page.keyboard.press("Escape")]),
    ];
    for (const close of closings) {
      // WebKit gives a link that is clicked no focus.
      await link.press("Enter");
      await expect(titleIn(page, title)).toBeVisible();
      await close();
      await expect(sheetOf(page)).toHaveCount(0);
      // As a whole page the task hides the link, which takes the focus from it.
      if (shape !== "whole") await expect(link).toBeFocused();
    }
    pages.release();
    // Long enough for the answers that nobody waits for any more.
    await page.waitForTimeout(1_000);
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(link).toBeVisible();
    expect(new URL(page.url()).search).toBe(filter);
    expect(await page.evaluate(() => window.history.length)).toBe(entries);

    await link.press("Enter");
    await expect(page).toHaveURL(TASK_URL);
    await expect(aheadOf(page)).toHaveCount(0);
    await expect(titleIn(page, title)).toBeVisible();
  });
}

test("goes back and forward between view and task on a slow network", async ({
  page,
  member,
}) => {
  const title = "Fundament";
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = linkTo(page, title);
  await hydrated(link);
  await hearing(page);
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      await new Promise((done) => setTimeout(done, 300));
      // The router gives up a request when another click follows.
      await route.continue().catch(() => {});
    },
  );
  await link.click();
  await expect(titleIn(page, title)).toBeVisible();
  await expect(page).toHaveURL(TASK_URL);
  for (let n = 0; n < 2; n++) {
    await page.goBack();
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(link).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
    await page.goForward();
    await expect(titleIn(page, title)).toBeVisible();
    await expect(page).toHaveURL(TASK_URL);
  }
  await expect(aheadOf(page)).toHaveCount(0);
});

for (const [how, expired, text] of [
  ["was deleted", false, "Diese Aufgabe wurde gelöscht."],
  ["cannot be restored", true, "Nicht mehr verfügbar"],
] as const) {
  test(`says in the sheet that the task ${how}`, async ({ page, member }) => {
    const title = "Fundament";
    member.addTask(title);
    await member.signIn();
    const pages = await holdAt(page, member.project.path, title);
    await linkTo(page, title).click();
    await expect(titleIn(page, title)).toBeVisible();
    member.deleteTask(title, expired);
    pages.release();

    await expect(sheetOf(page).getByText(text)).toBeVisible();
    await expect(titleIn(page, title)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { level: 1, name: member.project.name }),
    ).toBeVisible();
    await sheetOf(page)
      .getByRole("button", { name: "Schließen", exact: true })
      .click();
    await expect(sheetOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  });
}

test("replaces what the view knew by what others changed meanwhile, and keeps the focus", async ({
  page,
  member,
}) => {
  const title = "Fundament";
  member.addTask(title);
  await member.signIn();
  const pages = await holdAt(page, member.project.path, title);
  await linkTo(page, title).click();
  await expect(titleIn(page, title)).toBeVisible();
  await expect(aheadOf(page).getByText("Offen", { exact: true })).toBeVisible();
  const shape = sheetOf(page).getByRole("button", {
    name: "Öffnen als",
    exact: true,
  });
  await shape.focus();
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${member.userId}', true);
UPDATE app.task SET title = 'Fundament gießen', status_id = (SELECT id FROM app.task_status WHERE workspace_id = '${member.workspace.id}' AND name = 'In Arbeit')
 WHERE workspace_id = '${member.workspace.id}';
COMMIT;`);
  pages.release();

  await expect(titleIn(page, "Fundament gießen")).toBeVisible();
  await expect(titleIn(page, title)).toHaveCount(0);
  await expect(
    sheetOf(page).locator('[data-tip="Status ändern"]'),
  ).toContainText("In Arbeit");
  await expect(aheadOf(page)).toHaveCount(0);
  await expect(shape).toBeFocused();
});

test("offers nothing to change in a task that is only read", async ({
  page,
  member,
}) => {
  const title = "Fundament";
  member.addTask(title);
  member.mayEdit(false);
  await member.signIn();
  const pages = await holdAt(page, member.project.path, title);
  await linkTo(page, title).click();
  await expect(titleIn(page, title)).toBeVisible();
  const before = await titleIn(page, title).boundingBox();
  pages.release();
  await expect(aheadOf(page)).toHaveCount(0);
  await expect(titleIn(page, title)).toBeVisible();
  expect((await titleIn(page, title).boundingBox())!.x).toBe(before!.x);
  await expect(sheetOf(page).locator('[data-tip="Titel ändern"]')).toHaveCount(
    0,
  );
});

/** A table of a base with one entry. Returns its address. */
function addEntry({ userId, workspace }: Member, name: string) {
  const [base, table, field] = Array.from({ length: 3 }, () => randomUUID());
  const at = `'${workspace.id}', '${base}', '${table}'`;
  sql(`BEGIN;
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${field}', ${at}, 'Name', 'text', 1);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES (gen_random_uuid(), ${at}, '${JSON.stringify({ [field!]: name })}', 1);
COMMIT;`);
  return `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`;
}

test("opens an entry of a base while nothing answers", async ({
  page,
  member,
}) => {
  const path = addEntry(member, "Bohrer");
  await member.signIn();
  await page.goto(path);
  const cell = page
    .getByRole("table")
    .locator("[data-cell]", { hasText: "Bohrer" })
    .first();
  await hydrated(cell);
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(
    (url) => !url.pathname.startsWith("/_next/static/"),
    async (route) => {
      await promise;
      await route.continue().catch(() => {});
    },
  );
  await cell.click();
  const entry = page.getByRole("dialog", { name: "Bohrer", exact: true });
  await expect(entry.locator("h2 button", { hasText: "Bohrer" })).toBeVisible();
  await expect(page).toHaveURL(/eintrag=/);
  resolve();
  await expect(
    entry.getByRole("textbox", { name: "Beschreibung", exact: true }),
  ).toHaveAttribute("contenteditable", "true");
});
