import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import {
  controlService,
  expect,
  hydrated,
  reload,
  sql,
  test,
} from "./fixtures";
import { saveMark } from "./save-mark";

type Member = {
  userId: string;
  project: { id: string; path: string };
  workspace: { id: string };
};

const NOTE = /Gegen versehentliche Änderungen gesperrt/;
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const headers = () => ({ Origin: baseUrl, "Idempotency-Key": randomUUID() });

/** Adds a page to the project of the member. */
async function addPage(
  page: Page,
  { project, workspace }: Member,
  content = "# Regeln\n\nEin Anfang.",
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    { headers: headers(), data: { title: "Verbindlich", type, content } },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return {
    id,
    path: `${project.path}/dokumentation/${id}`,
    markdown: async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
    protect: async (protection: "none" | "locked") => {
      const response = await page.request.put(
        `/api/v1/pages/${id}/protection`,
        { headers: headers(), data: { protection } },
      );
      expect(response.status(), await response.text()).toBe(200);
    },
  };
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const lockIn = (page: Page) => button(page, "Offen, sperren");
const unlockIn = (page: Page) => button(page, "Gesperrt, entsperren");
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();
const reads = (page: Page) =>
  expect(field(page)).toHaveAttribute("contenteditable", "false");
const writes = (page: Page) =>
  expect(field(page)).toHaveAttribute("contenteditable", "true");

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(field(page)).toContainText("Ein Anfang.");
}
async function writeAfter(page: Page, text: string, more: string) {
  await field(page).getByText(text).click();
  await page.keyboard.press("End");
  await page.keyboard.type(more);
}
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("locks a page in every open window at once, and lets it be written again", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path, markdown } = await addPage(page, member);
  await open(page, path);
  const other = await page.context().newPage();
  await open(other, path);
  await saved(other);
  await writes(other);
  await other.evaluate(() => void Object.assign(window, { stays: true }));

  // By keyboard alone, and the focus stays where it was.
  await hydrated(lockIn(page));
  await lockIn(page).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Gesperrt. Unterseiten bleiben offen."),
  ).toBeVisible();
  await expect(unlockIn(page)).toBeFocused();
  for (const each of [page, other]) {
    await reads(each);
    await expect(each.getByText(NOTE)).toBeVisible();
    await expect(unlockIn(each)).toBeVisible();
    await expect(each.getByText(/nur noch lesen/)).toHaveCount(0);
  }

  const menu = page
    .getByRole("main")
    .locator("header")
    .getByRole("button", { name: "Aktionen für Verbindlich", exact: true });
  await menu.click();
  const item = (name: string) => page.getByRole("menuitem", { name });
  await expect(item("Umhängen")).toBeVisible();
  for (const change of [
    "Umbenennen",
    "Symbol ändern",
    "Eigenschaft hinzufügen",
  ]) {
    await expect(item(change)).toHaveCount(0);
  }
  await page.keyboard.press("Escape");

  await button(other, "Entsperren").click();
  for (const each of [page, other]) {
    await writes(each);
    await expect(each.getByText(NOTE)).toHaveCount(0);
    await expect(lockIn(each)).toBeVisible();
  }
  await writeAfter(other, "Ein Anfang.", " Und weiter.");
  await expect(field(page)).toContainText("Und weiter.");
  await saved(other);
  expect(await markdown()).toContain("Ein Anfang. Und weiter.");
  expect(await other.evaluate(() => "stays" in window)).toBe(true);
});

test("takes the lock back with one click", async ({ page, member }) => {
  await member.signIn();
  const { path } = await addPage(page, member);
  await open(page, path);
  await hydrated(lockIn(page));
  await lockIn(page).click();
  await reads(page);
  await button(page, "Rückgängig").click();
  await expect(page.getByText("Entsperrt", { exact: true })).toBeVisible();
  await writes(page);
  await expect(lockIn(page)).toBeVisible();
});

test("offers what was not stored, and never writes it later", async ({
  page,
  member,
}) => {
  const service = await controlService(page.context());
  await member.signIn();
  const { path, markdown, protect } = await addPage(page, member);
  await open(page, path);
  await saved(page);
  await service.take();
  await writeAfter(page, "Ein Anfang.", " Zu spät.");
  await expect(saveMark(page, "local")).toBeAttached();

  await protect("locked");
  await expect(page.getByText(NOTE)).toBeVisible();
  await reads(page);
  service.giveBack();
  const sheet = page.getByRole("dialog", { name: "Nicht gespeicherter Text" });
  // The next try may be half a minute away.
  await expect(sheet).toBeVisible({ timeout: 45_000 });
  await expect(sheet).toContainText("Die Seite wurde gesperrt");
  await expect(sheet.getByLabel("Dein Text")).toHaveValue(" Zu spät.");
  await sheet.getByRole("button", { name: "Schließen" }).click();
  await sheet.getByRole("button", { name: "Text verwerfen" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(field(page)).not.toContainText("Zu spät.");

  await button(page, "Entsperren").click();
  await writes(page);
  await writeAfter(page, "Ein Anfang.", " Neu.");
  await saved(page);
  expect(await markdown()).toContain("Ein Anfang. Neu.\n");
  // Not even the device still knows it.
  await reload(page);
  await expect(field(page)).toContainText("Ein Anfang. Neu.");
  await saved(page);
  await expect(sheet).toHaveCount(0);
  expect(await markdown()).not.toContain("Zu spät.");
});

test("tells who only reads and who has the page through a share, without a way to unlock it", async ({
  page,
  browser,
  member,
  colleague,
}) => {
  await member.signIn();
  const { id, path } = await addPage(page, member);
  sql(
    `UPDATE app.project_member SET role_id = ${role("project_viewer")} WHERE project_id = '${member.project.id}' AND user_id = '${colleague.userId}';`,
  );
  await open(page, path);
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const theirs = await context.newPage();
    const locked = theirs.getByRole("main").getByText("Gesperrt", {
      exact: true,
    });
    const isTold = async () => {
      await expect(theirs.getByText(NOTE)).toBeVisible();
      await expect(locked).toBeVisible();
      await expect(
        theirs.getByRole("button", { name: /sperren/i }),
      ).toHaveCount(0);
    };
    await theirs.goto(path);
    await expect(theirs.getByText("Ein Anfang.")).toBeVisible();
    await expect(theirs.getByRole("button", { name: /sperren/i })).toHaveCount(
      0,
    );
    await hydrated(lockIn(page));
    await lockIn(page).click();
    await isTold();
    await unlockIn(page).click();
    await expect(theirs.getByText(NOTE)).toHaveCount(0);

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
    await writes(theirs);
    await lockIn(page).click();
    await reads(theirs);
    await isTold();
    await unlockIn(page).click();
    await writes(theirs);
    await expect(theirs.getByText(NOTE)).toHaveCount(0);
    await writeAfter(theirs, "Ein Anfang.", " Von außen.");
    await saved(theirs);
    await expect(field(page)).toContainText("Von außen.");
  } finally {
    await context.close();
  }
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 760 },
    isMobile: true,
    hasTouch: true,
  });

  test("fits beside the title, also with large text", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const { path, protect } = await addPage(page, member);
    await open(page, path);
    for (const size of ["100%", "200%"]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, size);
      const fits = async (lock: Locator) => {
        await expect(lock).toBeVisible();
        const box = (await lock.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(375);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
      };
      await fits(lockIn(page));
      await protect("locked");
      await expect(page.getByText(NOTE)).toBeVisible();
      await fits(unlockIn(page));
      await fits(button(page, "Entsperren"));
      await protect("none");
    }
  });
});
