import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { addPerson, listOf, personIn } from "./choose-option";
import {
  controlService,
  expect,
  goTo,
  hydrated,
  reload,
  sql,
  test as base,
  type Member,
} from "./fixtures";
import { saveMark } from "./save-mark";

const TITLE = "Verbindlich";
const OTHERS = "Diese Seite dürfen nur bestimmte Personen bearbeiten";
const AMONG = "Du gehörst zu den Personen, die hier bearbeiten dürfen";
const PEOPLE = /^Nur bestimmte Personen/;
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const headers = () => ({ Origin: baseUrl, "Idempotency-Key": randomUUID() });

type Editors = { accounts?: string[]; groups?: string[]; subpages?: boolean };

/** The member manages the project. */
const test = base.extend<{
  addPage: (
    title?: string,
    parentId?: string,
  ) => Promise<{
    id: string;
    path: string;
    markdown: () => Promise<string>;
    restrict: (editors: Editors) => Promise<void>;
  }>;
}>({
  addPage: async ({ page, member }, provide) => {
    const { project, workspace, userId } = member;
    sql(
      `UPDATE app.project_member SET role_id = ${role("project_manager")} WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
    );
    await member.signIn();
    const type = psql(
      "postgres",
      `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
    );
    await provide(async (title = TITLE, parentId) => {
      const content = "# Regeln\n\nEin Anfang.";
      const response = await page.request.post(
        `/api/v1/projects/${project.id}/pages`,
        { headers: headers(), data: { title, type, content, parentId } },
      );
      expect(response.status(), await response.text()).toBe(201);
      const { id } = (await response.json()) as { id: string };
      return {
        id,
        path: `${project.path}/dokumentation/${id}`,
        markdown: async () =>
          (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
        restrict: async (data) => {
          const response = await page.request.put(
            `/api/v1/pages/${id}/editors`,
            { headers: headers(), data },
          );
          expect(response.status(), await response.text()).toBe(200);
        },
      };
    });
  },
});

/** Another account in a browser of its own. */
async function beside(
  browser: Browser,
  who: { signIn: (into?: BrowserContext) => Promise<void> },
  work: (page: Page) => Promise<void>,
) {
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await who.signIn(context);
    await work(await context.newPage());
  } finally {
    await context.close();
  }
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const arrow = (page: Page) => button(page, "Festlegen, wer bearbeiten darf");
const restrictedLock = (page: Page) =>
  page.getByRole("button", { name: /^Eingeschränkt/ });
const windowOf = (page: Page, title = TITLE) =>
  page.getByRole("dialog", { name: `Wer darf „${title}“ bearbeiten?` });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();
const reads = (page: Page) =>
  expect(field(page)).toHaveAttribute("contenteditable", "false");
const writes = (page: Page) =>
  expect(field(page)).toHaveAttribute("contenteditable", "true");

async function open(page: Page, path: string) {
  await goTo(page, path);
  await expect(field(page)).toContainText("Ein Anfang.");
}
async function writeAfter(page: Page, text: string, more: string) {
  await field(page).getByText(text).click();
  await page.keyboard.press("End");
  await page.keyboard.type(more);
}
async function menuOf(page: Page, title = TITLE) {
  const trigger = page
    .getByRole("main")
    .locator("header")
    .getByRole("button", { name: `Aktionen für ${title}`, exact: true });
  await hydrated(trigger);
  await trigger.click();
  await expect(page.getByRole("menu", { name: /^Aktionen/ })).toBeVisible();
  return (name: string) => page.getByRole("menuitem", { name, exact: true });
}
const toViewer = ({ project }: Member, userId: string) =>
  sql(
    `UPDATE app.project_member SET role_id = ${role("project_viewer")} WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );

test("leaves a page to those who are entered, in every open window at once", async ({
  page,
  browser,
  colleague,
  addPage,
}) => {
  const { path, markdown } = await addPage();
  await open(page, path);
  const other = await page.context().newPage();
  await open(other, path);
  await writes(other);

  await beside(browser, colleague, async (theirs) => {
    await open(theirs, path);
    await writes(theirs);
    await theirs.evaluate(() => void Object.assign(window, { stays: true }));

    // By keyboard, and whoever begins the list is on it.
    await hydrated(arrow(page));
    await arrow(page).focus();
    await page.keyboard.press("Enter");
    const sheet = windowOf(page);
    await expect(
      sheet.getByRole("radio", { name: /^Alle mit Bearbeitungsrecht/ }),
    ).toBeFocused();
    await sheet.getByRole("radio", { name: PEOPLE }).click();
    const entered = sheet.getByRole("list", { name: "Dürfen bearbeiten" });
    await expect(entered.getByRole("listitem")).toHaveCount(1);
    await reads(theirs);
    await expect(theirs.getByText(OTHERS).first()).toBeVisible();
    await expect(theirs.getByText(/nur noch lesen/)).toHaveCount(0);
    await writes(other);
    await expect(other.getByText(AMONG)).toBeVisible();

    await addPerson(
      sheet.getByRole("button", { name: "Person oder Gruppe hinzufügen" }),
      colleague.name,
    );
    await expect(entered).toContainText(colleague.name);
    await writes(theirs);
    await expect(theirs.getByText(AMONG)).toBeVisible();

    // Whoever manages the place may leave the list to others, after a word on what that means.
    await sheet
      .getByRole("button", { name: "Browser entfernen", exact: true })
      .click();
    const asked = page.getByRole("dialog", { name: "Dich selbst entfernen" });
    await asked.getByRole("button", { name: "Entfernen", exact: true }).click();
    await expect(entered.getByRole("listitem")).toHaveText([
      new RegExp(colleague.name),
    ]);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    for (const mine of [page, other]) {
      await reads(mine);
      await expect(mine.getByText(OTHERS).first()).toBeVisible();
      await expect(restrictedLock(mine)).toBeVisible();
    }

    await writeAfter(theirs, "Ein Anfang.", " Und weiter.");
    await saved(theirs);
    await expect(field(page)).toContainText("Und weiter.");
    expect(await markdown()).toContain("Ein Anfang. Und weiter.");
    expect(await theirs.evaluate(() => "stays" in window)).toBe(true);
  });

  // The lock leads to the list and never past it.
  await restrictedLock(page).click();
  const sheet = windowOf(page);
  await sheet
    .getByRole("radio", { name: /^Alle mit Bearbeitungsrecht/ })
    .click();
  await page.getByRole("button", { name: "Liste aufheben" }).click();
  await expect(
    sheet.getByRole("radio", { name: /^Alle mit Bearbeitungsrecht/ }),
  ).toBeChecked();
  await sheet.getByRole("button", { name: "Fertig" }).click();
  for (const mine of [page, other]) await writes(mine);
  await expect(button(page, "Offen, sperren")).toBeVisible();
});

test("asks before a list goes that was only just changed", async ({
  page,
  member,
  colleague,
  addPage,
}) => {
  const { path, restrict } = await addPage();
  await restrict({ accounts: [member.userId] });
  await open(page, path);
  await hydrated(restrictedLock(page));
  await restrictedLock(page).click();
  const sheet = windowOf(page);
  const add = sheet.getByRole("button", {
    name: "Person oder Gruppe hinzufügen",
  });
  await expect(add).toBeVisible();

  await add.click();
  const people = await listOf(add);
  await people.getByRole("searchbox").fill(colleague.name);
  await expect(personIn(people, colleague.name)).toBeVisible();
  // The page goes on showing the list as it was until the answer is there.
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await personIn(people, colleague.name).click();
  await sheet.getByRole("button", { name: "Fertig" }).click();
  await expect(sheet).toHaveCount(0);
  await restrictedLock(page).click();
  await expect(
    sheet.getByRole("list", { name: "Dürfen bearbeiten" }),
  ).toContainText(colleague.name);
  await sheet
    .getByRole("radio", { name: /^Alle mit Bearbeitungsrecht/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Liste aufheben" }),
  ).toBeVisible();
  answer();
});

test("covers the pages below it, which lead to where the list is", async ({
  page,
  browser,
  member,
  colleague,
  addPage,
}) => {
  const above = await addPage("Regelwerk");
  const { path } = await addPage(TITLE, above.id);
  await above.restrict({ accounts: [member.userId], subpages: true });

  await beside(browser, colleague, async (theirs) => {
    await open(theirs, path);
    await reads(theirs);
    await expect(theirs.getByText(OTHERS).first()).toBeVisible();
    const item = await menuOf(theirs);
    await expect(item("Als Archiv exportieren")).toBeVisible();
    for (const change of [
      "Umbenennen",
      "Symbol ändern",
      "Typ ändern",
      "Umhängen",
      "Unterseite anlegen",
      "Löschen",
    ]) {
      await expect(item(change)).toHaveCount(0);
    }
    await theirs.keyboard.press("Escape");
    await restrictedLock(theirs).click();
    const sheet = windowOf(theirs);
    await expect(sheet.getByText(/Du bist hier Bearbeiter/)).toBeVisible();
    await expect(sheet.getByRole("radio", { name: PEOPLE })).toBeDisabled();
    await expect(sheet.getByRole("switch")).toBeDisabled();
    await sheet.getByRole("link", { name: "„Regelwerk“" }).click();
    await expect(
      theirs.getByRole("heading", { level: 1, name: "Regelwerk" }),
    ).toBeVisible();
    await expect(sheet).toHaveCount(0);

    await goTo(
      theirs,
      `${member.project.path}/dokumentation/neu?unter=${above.id}`,
    );
    // The address of the former form only leads to the page above.
    await expect(theirs).toHaveURL(new RegExp(`/dokumentation/${above.id}$`));

    // Without its subpages the restriction ends below at once.
    await open(theirs, path);
    await reads(theirs);
    await open(page, above.path);
    await restrictedLock(page).click();
    await windowOf(page, "Regelwerk")
      .getByRole("switch", { name: "Gilt auch für Unterseiten" })
      .click();
    await writes(theirs);
    await expect(theirs.getByText(OTHERS)).toHaveCount(0);
  });
});

test("offers what was not stored, with that reason", async ({
  page,
  colleague,
  member,
  addPage,
}) => {
  const service = await controlService(page.context());
  const { path, markdown, restrict } = await addPage();
  await open(page, path);
  await saved(page);
  await service.take();
  await writeAfter(page, "Ein Anfang.", " Zu spät.");
  await expect(saveMark(page, "local")).toBeAttached();
  await restrict({ accounts: [colleague.userId] });
  await reads(page);
  service.giveBack();
  const sheet = page.getByRole("dialog", { name: "Nicht gespeicherter Text" });
  // The next try may be half a minute away.
  await expect(sheet).toBeVisible({ timeout: 45_000 });
  await expect(sheet).toContainText("nur noch bestimmte Personen bearbeiten");
  await expect(sheet.getByLabel("Dein Text")).toHaveValue(" Zu spät.");
  await sheet.getByRole("button", { name: "Schließen" }).click();
  await sheet.getByRole("button", { name: "Text verwerfen" }).click();
  await expect(sheet).toHaveCount(0);

  await restrict({ accounts: [member.userId] });
  await writes(page);
  await reload(page);
  await expect(field(page)).toContainText("Ein Anfang.");
  await expect(field(page)).not.toContainText("Zu spät.");
  expect(await markdown()).not.toContain("Zu spät.");
});

test("tells who only reads and who has the page through a share what holds for them", async ({
  page,
  browser,
  member,
  colleague,
  addPage,
}) => {
  const { id, path, restrict } = await addPage();
  toViewer(member, colleague.userId);
  await open(page, path);
  await beside(browser, colleague, async (theirs) => {
    const main = theirs.getByRole("main");
    await goTo(theirs, path);
    await expect(theirs.getByText("Ein Anfang.")).toBeVisible();
    await expect(arrow(theirs)).toHaveCount(0);
    await restrict({ accounts: [member.userId] });
    await expect(theirs.getByText(OTHERS)).toBeVisible();
    await expect(
      main.getByText("Eingeschränkt", { exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole("list", { name: "Dürfen bearbeiten" }),
    ).toContainText("Browser");
    await expect(arrow(theirs)).toHaveCount(0);
    await expect(restrictedLock(theirs)).toHaveCount(0);

    // From now on the page is all that is left, but to be edited.
    colleague.becomeGuest();
    sql(`DELETE FROM app.project_member WHERE project_id = '${member.project.id}' AND user_id = '${colleague.userId}';
INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, subpages, created_by) VALUES
  (gen_random_uuid(), '${id}', '${member.project.id}', '${member.workspace.id}', '${colleague.userId}', ${role("project_editor")}, false, '${member.userId}');`);
    await expect(async () => {
      await theirs.goto(`/workspaces/${member.workspace.id}/geteilt/${id}`);
      await expect(field(theirs)).toContainText("Ein Anfang.", {
        timeout: 10_000,
      });
    }).toPass();
    await reads(theirs);
    await expect(
      main.getByText("Eingeschränkt", { exact: true }),
    ).toBeVisible();
    // Nobody is named there.
    await expect(
      main.getByRole("list", { name: "Dürfen bearbeiten" }),
    ).toHaveCount(0);
    await restrict({ accounts: [member.userId, colleague.userId] });
    await writes(theirs);
    await expect(theirs.getByText(AMONG)).toBeVisible();
    await restrict({ accounts: [member.userId] });
    await reads(theirs);
    await expect(theirs.getByText(/nur noch lesen/)).toHaveCount(0);
  });
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 760 },
    isMobile: true,
    hasTouch: true,
  });

  test("leads there from the menu and fits, also with large text", async ({
    page,
    member,
    colleague,
    addPage,
  }) => {
    const { path, restrict } = await addPage();
    await open(page, path);
    const overflow = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
    for (const size of ["100%", "200%"]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, size);
      await restrict({ accounts: [member.userId, colleague.userId] });
      await expect(page.getByText(AMONG)).toBeVisible();
      await expect(arrow(page)).toBeHidden();
      const lock = (await restrictedLock(page).boundingBox())!;
      expect(Math.min(lock.width, lock.height)).toBeGreaterThanOrEqual(44);
      expect(lock.x + lock.width).toBeLessThanOrEqual(375);
      expect(await overflow()).toBeLessThanOrEqual(0);

      const item = await menuOf(page);
      await item("Wer darf bearbeiten?").click();
      const sheet = windowOf(page);
      await expect(sheet).toBeVisible();
      expect(
        await sheet.evaluate((it) =>
          Math.max(
            ...[it, ...it.querySelectorAll("div")].map(
              (part) => part.scrollWidth - part.clientWidth,
            ),
          ),
        ),
      ).toBeLessThanOrEqual(0);
      const remove = sheet.getByRole("button", {
        name: `${colleague.name} entfernen`,
      });
      await remove.scrollIntoViewIfNeeded();
      const box = (await remove.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      await sheet.getByRole("button", { name: "Fertig" }).click();
      await expect(sheet).toHaveCount(0);
    }
  });
});
