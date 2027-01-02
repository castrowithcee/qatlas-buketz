import type { Page } from "@playwright/test";
import {
  chatOfWorkspace,
  generalChannel,
  log,
  PHONE,
  reply,
  say,
  test,
} from "./chat";
import { expect, hydrated, sql } from "./fixtures";

const article = (page: Page, text: string) =>
  log(page).getByRole("article").filter({ hasText: text });
const thread = (page: Page) =>
  page.getByRole("complementary", { name: "Thread" });
const open = (page: Page) =>
  page.getByRole("button", { name: "In diesem Channel suchen" });
const popover = (page: Page) =>
  page.getByRole("dialog", { name: "In diesem Channel suchen" });

/** An old message with a reply, and so many after it that it is far out of sight. */
function filled(memberId: string, colleagueId: string, channel: string) {
  const old = say(colleagueId, channel, "Den Silvaner nehmen wir im Herbst");
  reply(memberId, old, "Abgemacht, zwanzig Kisten");
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${colleagueId}', true);
SELECT app.write_chat_message(gen_random_uuid(), '${channel}', 'Später ' || n) FROM generate_series(1, 60) n;
COMMIT;`);
  return old;
}

test("finds a message in the search and leads to its place, and to a reply in its thread", async ({
  page,
  member,
  colleague,
}) => {
  const general = generalChannel(member.workspace.id);
  member.addTask("Silvaner bestellen");
  filled(member.userId, colleague.userId, general);
  await member.signIn();
  await page.goto("/suche");
  const field = page.getByRole("textbox", { name: "Alles durchsuchen" });
  await hydrated(field);
  await field.fill("Silvaner");
  const hits = page
    .getByRole("list", { name: "Treffer" })
    .locator("[data-hit]");
  // The message comes behind the task.
  await expect(hits).toHaveCount(2);
  await expect(hits.nth(0)).toContainText("Silvaner bestellen");
  const tab = page.getByRole("button", { name: "Nachrichten 1" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText(colleague.name);
  await expect(page.locator("mark").first()).toHaveText("Silvaner");
  await hits.first().click();
  await expect(page).toHaveURL(new RegExp(`/chat/${general}\\?nachricht=`));
  await expect(
    article(page, "Den Silvaner nehmen wir im Herbst"),
  ).toBeInViewport();

  await hydrated(open(page));
  await open(page).press("Enter");
  await expect(
    popover(page).getByRole("combobox", { name: "Nachricht suchen" }),
  ).toBeFocused();
  await page.keyboard.type("zwanzig Kisten");
  const found = popover(page).getByRole("option");
  // Until the whole text is answered, Enter chooses nothing.
  await expect(popover(page).getByRole("status")).toHaveText("1 zur Auswahl");
  await expect(found).toHaveCount(1);
  await expect(found).toContainText("im Thread");
  await page.keyboard.press("Enter");
  await expect(popover(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\?thread=.*&nachricht=/);
  await expect(
    thread(page)
      .getByRole("article")
      .filter({ hasText: "Abgemacht, zwanzig Kisten" }),
  ).toBeInViewport();
});

test("keeps what is typed into the search while newer messages still come", async ({
  page,
  member,
  colleague,
}) => {
  const general = generalChannel(member.workspace.id);
  const old = filled(member.userId, colleague.userId, general);
  await member.signIn();
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route(/\/messages\?.*\bafter=/, async (route) => {
    await held;
    await route.continue();
  });
  const newer = page.waitForResponse(/\/messages\?.*\bafter=/);
  await page.goto(
    `${chatOfWorkspace(member.workspace.id)}/${general}?nachricht=${old}`,
  );
  const message = article(page, "Den Silvaner nehmen wir im Herbst");
  await expect(message).toBeFocused();
  await hydrated(open(page));
  await open(page).press("Enter");
  const field = popover(page).getByRole("combobox");
  await expect(field).toBeFocused();
  arrive();
  await newer;
  await expect(article(page, "Später 30")).toBeAttached();
  await expect(field).toBeFocused();
});

test("finds a message in a channel on a phone, and the whole search with its filters", async ({
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  filled(colleague.userId, member.userId, general);
  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const page = await phone.newPage();
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);
  await hydrated(open(page));
  await open(page).tap();
  const input = popover(page).getByRole("combobox", {
    name: "Nachricht suchen",
  });
  await input.fill("Silvaner");
  await popover(page)
    .getByRole("option", { name: /Den Silvaner nehmen/ })
    .tap();
  await expect(
    article(page, "Den Silvaner nehmen wir im Herbst"),
  ).toBeInViewport();
  // Nothing sticks out at the side.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await open(page).tap();
  await popover(page).getByRole("option", { name: "Mit Filtern suchen" }).tap();
  await expect(page).toHaveURL(
    new RegExp(`/suche\\?art=nachrichten&channel=${general}`),
  );
  await expect(page.getByRole("button", { name: /^Channel: / })).toBeVisible();
});
