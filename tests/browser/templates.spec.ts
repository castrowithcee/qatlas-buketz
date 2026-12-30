import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import { addBoard, headers } from "./board";
import { expect, goTo, hydrated, sql, test, type Member } from "./fixtures";

/** A picture of one black pixel. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const windowOf = (page: Page) => page.getByRole("dialog");

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`/api/v1/${path}`, {
    headers: headers(),
    data,
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** A page with a picture and one page below it. */
async function originals(page: Page, member: Member) {
  const response = await page.request.post(
    `/api/v1/projects/${member.project.id}/files?name=punkt.png`,
    {
      headers: {
        Origin: baseUrl,
        "Idempotency-Key": randomUUID(),
        "Content-Type": "application/octet-stream",
      },
      data: PNG,
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id: file } = (await response.json()) as { id: string };
  await filesScanned(member.workspace.id);
  const pages = `projects/${member.project.id}/pages`;
  const top = await post(page, pages, {
    title: "Wochenrunde",
    content: `Anfang.\n\n::image[Punkt]{file="${file}"}`,
  });
  await post(page, pages, { title: "Anhang", parentId: top });
  return top;
}

/** Opens an entry of the menu of this name and waits for its window. */
async function choose(page: Page, menu: string, entry: string) {
  const button = page
    .getByRole("main")
    .getByRole("button", { name: `Aktionen für ${menu}`, exact: true })
    .first();
  await hydrated(button);
  await button.click();
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
  await expect(windowOf(page)).toBeVisible();
}

async function save(page: Page, name: string) {
  const sheet = windowOf(page);
  await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(name);
  await expect(sheet.getByText(/außer Gästen/)).toBeVisible();
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(
    page.getByText(`„${name}“ steht jetzt bei den Vorlagen.`),
  ).toBeVisible();
}

test("saves a page and a board as templates, begins with them and manages them", async ({
  page,
  member,
}) => {
  // Who saves a template manages the place of the original.
  sql(`UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager')
 WHERE project_id = '${member.project.id}' AND user_id = '${member.userId}';`);
  await member.signIn();
  const top = await originals(page, member);
  const pages = `${member.project.path}/dokumentation`;

  await page.goto(`${pages}/${top}`);
  await choose(page, "Wochenrunde", "Als Vorlage speichern");
  await expect(
    windowOf(page).getByRole("checkbox", { name: "Mit Unterseiten" }),
  ).toBeChecked();
  await save(page, "Wochenrunde");

  const empty = await post(page, `projects/${member.project.id}/pages`, {
    title: "Leer",
  });
  await goTo(page, `${pages}/${empty}`);
  const begin = page.getByRole("button", { name: "Mit Vorlage beginnen" });
  await hydrated(begin);
  await begin.click();
  await expect(
    windowOf(page).getByRole("button", { name: "Wochenrunde", exact: true }),
  ).toContainText("Eigene");
  await windowOf(page)
    .getByRole("button", { name: "Wochenrunde", exact: true })
    .click();
  const preview = windowOf(page).getByRole("region", { name: "Vorschau" });
  await expect(preview).toContainText("Anfang.");
  await expect(preview).toContainText("Anhang");
  await windowOf(page).getByRole("button", { name: "Übernehmen" }).click();
  await expect(windowOf(page)).toHaveCount(0);
  await expect(field(page)).toContainText("Anfang.");
  await expect(field(page).locator("figure img")).toBeVisible();
  await expect(begin).toHaveCount(0);
  await expect(field(page)).toBeFocused();

  await addBoard(page, member, "Ablauf");
  await goTo(page, `${member.project.path}/boards`);
  await choose(page, "Ablauf", "Als Vorlage speichern");
  await save(page, "Ablauf");
  const fromTemplate = page.getByRole("button", { name: "Board aus Vorlage" });
  await hydrated(fromTemplate);
  await fromTemplate.click();
  await windowOf(page)
    .getByRole("button", { name: "Ablauf", exact: true })
    .click();
  await windowOf(page).getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/\/boards\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();

  await goTo(page, `/workspaces/${member.workspace.id}/einstellungen/vorlagen`);
  const list = page.getByRole("list", { name: "Eigene Vorlagen" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await choose(page, "Ablauf", "Umbenennen und beschreiben");
  await windowOf(page)
    .getByRole("textbox", { name: "Name" })
    .fill("Abläufe zeichnen");
  await windowOf(page).getByRole("button", { name: "Speichern" }).click();
  await expect(list).toContainText("Abläufe zeichnen");
  await choose(page, "Abläufe zeichnen", "Löschen");
  await windowOf(page).getByRole("button", { name: "Löschen" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
});
