import type { Page } from "@playwright/test";
import {
  chatOfWorkspace,
  field,
  generalChannel,
  log,
  PHONE,
  say,
  test,
} from "./chat";
import { expect, hydrated, sql } from "./fixtures";

/** Changes the task as somebody else would, the open pages hear of it. */
const changeTask = (id: string, change: string) =>
  sql(`BEGIN;
UPDATE app.task t SET ${change}, version = version + 1 WHERE id = '${id}';
SELECT app.append_change(t.workspace_id, p.project_id, 'task', t.id, 'upsert', t.version, NULL)
  FROM app.task t JOIN app.task_project p ON p.task_id = t.id WHERE t.id = '${id}';
COMMIT;`);
const message = (page: Page, text: string) =>
  log(page).getByRole("article").filter({ hasText: text });

test("makes a task from a message with two clicks, and both lead to each other", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  const channel = `${chatOfWorkspace(member.workspace.id)}/${general}`;
  const { path } = member.addProject("Abfüllung");
  const said = say(colleague.userId, general, "Die Etiketten fehlen noch");
  await member.signIn();
  await page.goto(channel);
  const second = await elsewhere();
  await colleague.signIn(second);
  const theirs = await second.newPage();
  await theirs.goto(channel);
  await expect(message(theirs, "Die Etiketten")).toBeVisible();

  const mine = message(page, "Die Etiketten");
  const make = mine.getByRole("button", { name: "Aufgabe daraus machen" });
  await hydrated(make);
  await mine.hover();
  await make.click();
  await page
    .getByRole("dialog", { name: "Aufgabe anlegen in" })
    .getByRole("option", { name: "Abfüllung" })
    .click();
  const card = mine.getByRole("link", { name: /^Aufgabe: / });
  await expect(card).toContainText("Die Etiketten fehlen noch");
  await expect(card).toContainText("Offen");
  await expect(card).toHaveAttribute("href", new RegExp(`${path}/aufgaben/`));
  await expect(page.getByText("Aufgabe in „Abfüllung“ angelegt")).toBeVisible();

  const id = (await card.getAttribute("href"))!.split("/").at(-1)!;
  changeTask(
    id,
    "title = 'Etiketten drucken', status_id = (SELECT s.id FROM app.task_status s WHERE s.workspace_id = t.workspace_id AND s.is_default_done)",
  );
  await expect(card).toContainText("Etiketten drucken");
  await expect(card).toContainText("Erledigt");

  // Without access to the project there is nothing but that.
  const hidden = message(theirs, "Die Etiketten").locator("[data-card]");
  await expect(hidden).toHaveText("Aufgabe: Kein Zugriff");
  expect(await theirs.content()).not.toContain("Etiketten drucken");

  await card.click();
  await expect(page).toHaveURL(new RegExp(`/aufgaben/${id}`));
  const back = page
    .locator("[data-chat-links]")
    .getByRole("link", { name: /Die Etiketten fehlen noch/ });
  await expect(
    page.getByRole("heading", { name: "Verknüpfungen im Chat" }),
  ).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(new RegExp(`nachricht=${said}`));
  await expect(message(page, "Die Etiketten")).toBeFocused();
});

test("links a task and mentions somebody with a finger", async ({
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  member.addTask("Korken bestellen");
  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const page = await phone.newPage();
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);
  await hydrated(field(page));
  await field(page).fill("Schon erledigt?");

  await page.getByRole("button", { name: "Verlinken" }).tap();
  const objects = page.getByRole("dialog", { name: "Verlinken" });
  await objects.getByRole("combobox").fill("Korken");
  await objects.getByRole("option", { name: /Korken bestellen/ }).tap();
  await expect(objects).toHaveCount(0);
  await expect(field(page)).toHaveValue(
    /^Schon erledigt\? (\S+-\d+ )?Korken bestellen $/,
  );
  await expect(
    page.getByRole("list", { name: "Im Text verlinkt" }),
  ).toContainText("Korken bestellen");

  await page.getByRole("button", { name: "Jemanden erwähnen" }).tap();
  const people = page.getByRole("dialog", { name: "Jemanden erwähnen" });
  await people.getByRole("combobox").fill("Browser");
  await people.getByRole("option", { name: "Browser", exact: true }).tap();
  await expect(field(page)).toHaveValue(/ @Browser $/);

  await page.getByRole("button", { name: "Senden" }).tap();
  const sent = message(page, "Schon erledigt?");
  await expect(sent.getByRole("link", { name: /^Aufgabe: / })).toContainText(
    "Korken bestellen",
  );
  await expect(sent).not.toContainText("/aufgaben/");
});
