import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, reload, test, type Member } from "./fixtures";

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const preview = (page: Page, name: string) =>
  page.getByRole("img", { name: `Vorschau von ${name}` });

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`/api/v1${path}`, {
    headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { id: string };
}
const draw = (page: Page, board: string, text: string) =>
  post(page, `/boards/${board}/elements`, { add: [{ type: "text", text }] });
async function addBoard(page: Page, { project }: Member, name: string) {
  const { id } = await post(page, `/projects/${project.id}/boards`, { name });
  await draw(page, id, "Start");
  return id;
}
async function addPage(
  page: Page,
  { project, workspace }: Member,
  content: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const data = { title: "Mit Boards", type, content };
  const { id } = await post(page, `/projects/${project.id}/pages`, data);
  return { id, path: `${project.path}/dokumentation/${id}` };
}

test("embeds boards from the slash menu, and what they show follows them", async ({
  page,
  member,
}) => {
  await member.signIn();
  const board = await addBoard(page, member, "Ablauf");
  const { id, path } = await addPage(page, member, "Anfang.");
  await page.goto(path);

  // All of it with the keyboard.
  await field(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/board");
  await expect(page.getByRole("option", { name: "Board" })).toBeVisible();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Board einbetten" });
  const search = sheet.getByRole("searchbox", { name: "Board suchen" });
  await expect(search).toBeFocused();
  await expect(sheet.getByRole("button", { name: /^Ablauf/ })).toBeVisible();
  await page.keyboard.type("Ablauf");
  await expect(sheet.getByText("1 Board", { exact: true })).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(preview(page, "Ablauf")).toBeVisible();

  await page.keyboard.type("/board");
  await expect(page.getByRole("option", { name: "Board" })).toBeVisible();
  await page.keyboard.press("Enter");
  await search.fill("Skizze");
  await sheet
    .getByRole("button", { name: "Neues Board „Skizze“ anlegen" })
    .click();
  await expect(preview(page, "Skizze")).toBeVisible();
  await expect(page.getByText("Vom Server bestätigt")).toBeVisible();
  const content = await page.request.get(`/api/v1/pages/${id}/content`);
  const text = await content.text();
  expect(text.match(/^::board\[(Ablauf|Skizze)\]/gm)).toHaveLength(2);

  const address = () => preview(page, "Ablauf").getAttribute("src");
  const before = await address();
  await draw(page, board, "Dazu");
  await expect.poll(address, { timeout: 40_000 }).not.toBe(before);

  await reload(page);
  // Of the editor, which takes the place of what the server has sent.
  const open = field(page).getByRole("link", { name: "Öffnen: Ablauf" });
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/boards/${board}`));
});

test("loads a board only near the view, and shows those of a task on a phone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const task = member.addTask("Mit Zeichnung");
  await member.signIn();
  const board = await addBoard(page, member, "Ablauf");
  const { path } = await addPage(
    page,
    member,
    `${"Ein Absatz.\n\n".repeat(200)}::board[x]{board="${board}"}`,
  );
  const fits = () =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);
  let loaded = 0;
  page.on("request", (request) => {
    if (request.url().includes(`/boards/${board}/svg`)) loaded++;
  });
  await page.goto(path);
  // Of the editor, which takes the place of what the server has sent.
  const inEditor = field(page).getByRole("img", {
    name: "Vorschau von Ablauf",
  });
  await expect(inEditor).toBeAttached();
  await expect(page.getByText("Vom Server bestätigt")).toBeAttached();
  expect(loaded).toBe(0);
  await inEditor.scrollIntoViewIfNeeded();
  await expect.poll(() => loaded).toBeGreaterThan(0);
  await fits();

  // As in reload: WebKit may be busy with a refresh of the view.
  await expect(async () => {
    await page.goto(task);
  }).toPass();
  const links = page.locator("[data-links=task]");
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await page.getByRole("menuitem", { name: "Verknüpfung" }).click();
  await expect(
    links.getByRole("heading", { name: "Verknüpfte Inhalte" }),
  ).toBeVisible();
  await links
    .getByLabel("Seite oder Board über den Titel suchen")
    .fill("Ablauf");
  await page.keyboard.press("Enter");
  await links.getByRole("button", { name: "„Ablauf“ verknüpfen" }).click();
  await expect(preview(page, "Ablauf")).toBeVisible();
  await expect(
    links.getByRole("link", { name: "Öffnen: Ablauf" }),
  ).toBeVisible();
  await fits();
  await links
    .getByRole("button", { name: "Aktionen für die Verknüpfung mit „Ablauf“" })
    .click();
  await page.getByRole("menuitem", { name: "Verknüpfung lösen" }).click();
  await expect(preview(page, "Ablauf")).toBeHidden();
});
