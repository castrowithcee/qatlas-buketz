import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { addPerson } from "./choose-option";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

const BOOK = "Oboenschule";

async function call<T>(
  page: Page,
  method: string,
  path: string,
  data?: object,
) {
  const answer = await page.request.fetch(`/api/v1/${path}`, {
    method,
    headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
    data,
  });
  expect(answer.ok(), await answer.text()).toBe(true);
  return (await answer.json()) as T;
}
const post = (page: Page, path: string, data: object) =>
  call<{ id: string }>(page, "POST", path, data);
const nameField = async (page: Page, table: string) =>
  (await call<{ data: { id: string }[] }>(page, "GET", `${table}/fields`))
    .data[0]!.id;

const makeOwner = (workspace: string, userId: string) =>
  sql(`UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE workspace_id = '${workspace}' AND user_id = '${userId}';`);

test("keeps an own base from the owner until invited, and hands it over", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  const workspace = member.workspace.id;
  // Both, because the workspace keeps an owner when the account of the colleague is removed.
  makeOwner(workspace, member.userId);
  makeOwner(workspace, colleague.userId);
  await member.signIn();
  await page.goto(`/workspaces/${workspace}/persoenlich`);
  await expect(page).toHaveURL(/\/persoenlich\/[0-9a-f-]{36}$/);

  await expect(page.getByText("Noch keine Bases.")).toBeVisible();
  const add = page.getByRole("button", { name: "Base", exact: true });
  await hydrated(add);
  await add.click();
  const sheet = page.getByRole("dialog", { name: "Neue Base" });
  await sheet.getByLabel("Name").fill("Lesestoff");
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/\/bases\/[0-9a-f-]{36}\/tabellen$/);
  const own = /\/bases\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const main = page.getByRole("main");
  await main.getByLabel("Name der neuen Tabelle").fill("Bücher");
  const addTable = main.getByRole("button", { name: "Tabelle anlegen" });
  await hydrated(addTable);
  await addTable.click();
  await expect(page).toHaveURL(/\/tabellen\/[0-9a-f-]{36}$/);
  const ownTable = new URL(page.url()).pathname.split("/").at(-1)!;
  await expect(
    page.getByRole("link", { name: "Persönlich", exact: true }),
  ).toHaveAttribute("href", /\/persoenlich\/[0-9a-f-]{36}$/);
  await page
    .getByRole("navigation", { name: "Bereiche", exact: true })
    .getByRole("link", { name: "Bases", exact: true })
    .click();
  await expect(
    page
      .getByRole("list", { name: `Bases in ${member.workspace.name}` })
      .getByRole("listitem")
      .filter({ hasText: "Lesestoff" }),
  ).toContainText("Persönlich");

  // A base of the team with a link into the own one, as an agent of the member would make it.
  const books = `bases/${own}/tables/${ownTable}`;
  const book = await post(page, `${books}/entries`, {
    values: { [await nameField(page, books)]: BOOK },
  });
  const shop = await post(page, `workspaces/${workspace}/bases`, {
    name: "Bestellungen",
  });
  const table = await post(page, `bases/${shop.id}/tables`, {
    name: "Bestellung",
  });
  const orders = `bases/${shop.id}/tables/${table.id}`;
  const link = await post(page, `${orders}/fields`, {
    name: "Buch",
    type: "link",
    link: { kind: "entry", tableId: ownTable, multiple: true },
  });
  const order = await post(page, `${orders}/entries`, {
    values: {
      [await nameField(page, orders)]: "Auftrag 1",
      [link.id]: [book.id],
    },
  });

  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const owner = await context.newPage();
  const overview = `/workspaces/${workspace}/bases`;
  await owner.goto(overview);
  const list = owner.getByRole("table", { name: "Bases" });
  await expect(list).toContainText("Bestellungen");
  // The heading and the base of the team.
  await expect(list.getByRole("row")).toHaveCount(2);
  await expect(owner.getByText("Lesestoff")).toHaveCount(0);
  await expect(list).not.toContainText("Persönlich");
  await owner.goto(`${overview}/${own}`);
  await expect(
    owner.getByRole("heading", { name: "Nicht gefunden" }),
  ).toBeVisible();
  await expect(owner.getByText("Lesestoff")).toHaveCount(0);
  await owner.goto(`${overview}/${shop.id}/tabellen/${table.id}`);
  const linked = owner.locator(`[data-cell="${order.id}:${link.id}"]`);
  await expect(linked).toContainText("Keine Berechtigung");
  await expect(linked).not.toHaveText(/\d/);
  await expect(owner.getByText(BOOK)).toHaveCount(0);

  await page.goto(`${overview}/${own}/einstellungen/personen`);
  await expect(page.getByText("Verantwortliche Gruppe")).toHaveCount(0);
  const who = page.getByRole("button", { name: "Person hinzufügen" });
  await hydrated(who);
  await addPerson(who, colleague.name.slice(0, 12));
  await page.getByRole("button", { name: "Zugriff bestätigen" }).press("Enter");
  await expect(page.getByText("Person hinzugefügt.")).toBeVisible();

  await reload(owner);
  await expect(linked).toContainText(BOOK);
  await owner.goto(overview);
  await expect(
    list.getByRole("row").filter({ hasText: "Lesestoff" }),
  ).toContainText("Persönlich von Browser");

  await goTo(page, `${overview}/${own}/tabellen/${ownTable}`);
  const menu = page.getByRole("main").getByRole("button", {
    name: "Aktionen für Base Lesestoff",
  });
  await hydrated(menu);
  await menu.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Ans Team übergeben" }).click();
  const handover = page.getByRole("dialog", {
    name: "„Lesestoff“ ans Team übergeben",
  });
  await expect(
    handover.getByRole("list", { name: "Gewählte Verwalter" }),
  ).toContainText(member.email);
  await handover.getByRole("button", { name: "Weiter" }).click();
  const preview = handover.getByRole("region", { name: "Vorschau" });
  await expect(preview).toContainText("1 Tabelle, 1 Eintrag und 0 Dateien");
  await expect(preview).toContainText("Die Übergabe ist endgültig.");
  await handover.getByRole("button", { name: "Übergeben" }).click();
  await expect(handover).toBeHidden();
  await expect(
    page.getByText("„Lesestoff“ gehört jetzt dem Team."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Persönlich", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Lesestoff" })).toBeVisible();
  await context.close();
});
