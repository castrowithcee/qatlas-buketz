import type { Page } from "@playwright/test";
import { chatOfWorkspace, field, log, PHONE, test } from "./chat";
import { expect, goTo, hydrated, sql } from "./fixtures";

const areas = (page: Page) =>
  page.getByRole("navigation", { name: "Projektbereiche" });
const listed = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Channels" })
    .getByRole("link", { name: new RegExp(`^${name}`) });
async function pickInMenu(page: Page, item: string) {
  const menu = page.getByRole("button", { name: "Channel-Menü" });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("a project gets its channel, a guest writes along until the access ends", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  const { id, name, path } = member.project;
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${id}' AND user_id = '${member.userId}';`,
  );
  colleague.becomeGuest();
  await member.signIn();

  await page.goto(`${path}/einstellungen`);
  const on = page.getByRole("button", { name: "Chat einschalten" });
  await hydrated(on);
  await on.click();
  await expect(
    page.getByRole("button", { name: "Chat ausschalten" }),
  ).toBeVisible();
  await areas(page).getByRole("link", { name: "Chat" }).click();
  await hydrated(field(page));
  await expect(page.getByText("Hier lesen auch Gäste")).toBeVisible();
  await field(page).fill("Los geht es im Projekt");
  await field(page).press("Enter");
  await expect(log(page)).toContainText("Los geht es im Projekt");

  // A thread opens within the project.
  await log(page).getByRole("article").last().hover();
  await log(page)
    .getByRole("button", { name: "Im Thread antworten" })
    .last()
    .click();
  await expect(page).toHaveURL(new RegExp(`${path}/chat\\?thread=`));
  const answer = page.getByRole("textbox", { name: "Antworten" });
  await answer.fill("Und weiter im Thread");
  await answer.press("Enter");
  await expect(
    page.getByRole("log", { name: "Antworten im Thread" }),
  ).toContainText("Und weiter im Thread");
  await page.getByRole("button", { name: "Thread schließen" }).click();
  await expect(page).toHaveURL(new RegExp(`${path}/chat$`));

  await goTo(page, chatOfWorkspace(member.workspace.id));
  await listed(page, name).click();
  await expect(log(page)).toContainText("Los geht es im Projekt");
  await page.getByRole("link", { name: "Zum Projekt" }).click();
  await expect(page).toHaveURL(new RegExp(`${path}$`));

  await goTo(page, chatOfWorkspace(member.workspace.id));
  await listed(page, name).click();
  // Until then the first channel is there, with a menu of its own.
  await expect(log(page)).toContainText("Los geht es im Projekt");
  await pickInMenu(page, "Ausblenden");
  await expect(listed(page, name)).toHaveCount(0);

  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const theirs = await phone.newPage();
  await theirs.goto(`${path}/chat`);
  await expect(theirs.getByText("Hier lesen auch Gäste")).toBeVisible();
  await expect(log(theirs)).toContainText("Los geht es im Projekt");
  await pickInMenu(theirs, "Ausblenden");
  await pickInMenu(theirs, "Einblenden");
  await hydrated(field(theirs));
  await field(theirs).fill("Antwort vom Handy");
  await theirs.getByRole("button", { name: "Senden" }).tap();
  await expect(log(theirs)).toContainText("Antwort vom Handy");

  sql(
    `DELETE FROM app.project_member WHERE project_id = '${id}' AND user_id = '${colleague.userId}';`,
  );
  await expect(field(theirs)).toHaveCount(0);
  await expect(log(theirs)).toHaveCount(0);
});
