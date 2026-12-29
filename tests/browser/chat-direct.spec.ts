import type { Page } from "@playwright/test";
import { chatOfWorkspace, field, log, PHONE, test } from "./chat";
import { expect, goTo, hydrated } from "./fixtures";

const search = (page: Page) =>
  page.getByRole("combobox", { name: "Person oder Channel suchen" });
/** The direct conversations in the list, by the person. */
const listed = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Direktnachrichten" })
    .getByRole("link", { name: new RegExp(`^${name}`) });
/** Until the conversation is there, another channel may be, with a field of its own. */
const fieldTo = (page: Page, name: string) =>
  page.getByRole("textbox", { name: `Nachricht an ${name}` });

test("finds somebody by typing, writes in private and hides it until the next message", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  const ME = "Browser";
  const chat = chatOfWorkspace(member.workspace.id);
  await member.signIn();
  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const theirs = await phone.newPage();
  await theirs.goto(chat);
  await expect(
    theirs.getByRole("heading", { name: "Direktnachrichten" }),
  ).toBeVisible();
  await expect(listed(theirs, ME)).toHaveCount(0);

  await page.goto(chat);
  await hydrated(search(page));
  // Enter comes before the server has said who that is.
  await search(page).pressSequentially(colleague.name.slice(0, 4));
  await search(page).press("Enter");
  await expect(fieldTo(page, colleague.name)).toBeFocused();
  await page.keyboard.type("Nur wir beide");
  await page.keyboard.press("Enter");
  await expect(log(page)).toContainText("Nur wir beide");
  await expect(listed(page, colleague.name)).toBeVisible();

  // It appears there without a reload.
  await expect(listed(theirs, ME)).toHaveAccessibleName(/1 ungelesen/);
  await listed(theirs, ME).tap();
  await expect(log(theirs)).toContainText("Nur wir beide");
  await hydrated(field(theirs));
  await field(theirs).fill("Gern");
  await theirs.getByRole("button", { name: "Senden" }).tap();
  await expect(log(page)).toContainText("Gern");

  await goTo(page, member.project.path);
  await expect(page.getByRole("main")).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Suchen", exact: true });
  await expect(
    dialog.getByRole("combobox", { name: "Alles durchsuchen" }),
  ).toBeFocused();
  await page.keyboard.type(colleague.name.slice(0, 4));
  await expect(dialog.getByRole("option").first()).toContainText(
    "Nachricht schreiben",
  );
  await page.keyboard.press("Enter");
  await expect(log(page)).toContainText("Gern");
  await expect(fieldTo(page, colleague.name)).toBeFocused();

  const menu = page.getByRole("button", { name: "Menü der Unterhaltung" });
  await hydrated(menu);
  await menu.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Ausblenden"]);
  await page.getByRole("menuitem", { name: "Ausblenden" }).click();
  await expect(listed(page, colleague.name)).toHaveCount(0);
  await field(theirs).fill("Noch etwas");
  await theirs.getByRole("button", { name: "Senden" }).tap();
  await expect(listed(page, colleague.name)).toBeVisible();
});

test("chooses somebody to write to on a phone, those written with first", async ({
  member,
  colleague,
  elsewhere,
}) => {
  colleague.becomeGuest();
  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const page = await phone.newPage();
  // A guest without any channel.
  await page.goto(chatOfWorkspace(member.workspace.id));
  const write = page.getByRole("button", { name: "Nachricht schreiben" });
  const choose = async () => {
    await hydrated(write);
    await write.tap();
    await expect(
      page.getByRole("searchbox", { name: "Personen durchsuchen" }),
    ).toBeVisible();
  };
  await choose();
  await page.getByRole("option", { name: /Browser/ }).tap();
  await hydrated(fieldTo(page, "Browser"));
  await fieldTo(page, "Browser").fill("Hallo");
  await page.getByRole("button", { name: "Senden" }).tap();
  await expect(log(page)).toContainText("Hallo");

  await page.getByRole("link", { name: "Zurück zu den Channels" }).tap();
  await expect(listed(page, "Browser")).toBeVisible();
  await choose();
  await expect(page.getByRole("group", { name: "Zuletzt" })).toContainText(
    "Browser",
  );
});
