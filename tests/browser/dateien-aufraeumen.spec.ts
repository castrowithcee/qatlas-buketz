import type { Locator, Page } from "@playwright/test";
import { filesScanned } from "../integration/stack";
import {
  expect,
  goTo,
  hydrated,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";

async function choose(page: Page, trigger: Locator, name: string) {
  await hydrated(trigger);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function upload(page: Page, name: string) {
  const chooser = page.waitForEvent("filechooser");
  await choose(
    page,
    page.getByRole("main").getByRole("button", { name: "Hinzufügen" }),
    "Datei hochladen",
  );
  await (
    await chooser
  ).setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Inhalt") });
  await expect(page.getByRole("link", { name })).toBeVisible();
}

const manages = ({ project, userId }: Member) =>
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );

const box = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: `${name} auswählen` });

/** Nothing may push the page itself wider than the window. */
const fits = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    )
    .toBe(true);

test("moves an unused file to the trash and keeps one that is used meanwhile", async ({
  page,
  member,
}) => {
  manages(member);
  await member.signIn();
  const files = `${member.project.path}/dateien`;
  await page.goto(files);
  await upload(page, "Alt.txt");
  await upload(page, "Plan.txt");
  await filesScanned(member.workspace.id);
  const planId = (await page
    .getByRole("link", { name: "Plan.txt" })
    .getAttribute("href"))!
    .split("/")
    .at(-1)!;

  await reload(page);
  const entry = page.getByRole("link", { name: "Aufräumen" });
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`${files}/aufraeumen$`));
  await expect(
    page.getByRole("heading", { name: "Aufräumen", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /löschen/ })).toHaveCount(0);

  await hydrated(box(page, "Alt.txt"));
  await box(page, "Alt.txt").check();
  await box(page, "Plan.txt").check();
  await page.getByRole("button", { name: /^2 löschen/ }).click();
  const dialog = page.getByRole("dialog", { name: "Dateien löschen?" });
  await expect(dialog.getByText(/persönlichen Bereichen/)).toBeVisible();

  const task = member.addTask("Bauplan").split("/").at(-1)!;
  sql(
    `INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${task}', '${member.workspace.id}', '${member.project.id}', '${planId}');`,
  );
  await dialog.getByRole("button", { name: "2 löschen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText("„Plan.txt“ bleibt: wird inzwischen verwendet in"),
  ).toBeVisible();
  await expect(box(page, "Alt.txt")).toHaveCount(0);
  await expect(box(page, "Plan.txt")).toHaveCount(0);

  await goTo(page, files);
  await expect(page.getByRole("link", { name: "Plan.txt" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Alt.txt" })).toHaveCount(0);
});

test("is reached from a menu on a phone and fits it with large text", async ({
  page,
  member,
}) => {
  manages(member);
  await member.signIn();
  const files = `${member.project.path}/dateien`;
  await page.goto(files);
  await upload(page, "Ein-ziemlich-langer-Dateiname-ohne-Leerzeichen.txt");
  await filesScanned(member.workspace.id);

  await page.setViewportSize({ width: 375, height: 812 });
  await reload(page);
  await choose(
    page,
    page.getByRole("button", { name: "Weitere Aktionen für Dateien" }),
    "Aufräumen",
  );
  await expect(page).toHaveURL(new RegExp(`${files}/aufraeumen$`));
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const check = box(page, "Ein-ziemlich-langer-Dateiname-ohne-Leerzeichen.txt");
  await hydrated(check);
  await check.check();
  await fits(page);
  await page.getByRole("button", { name: /^1 löschen/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await fits(page);
});
