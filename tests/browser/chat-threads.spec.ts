import type { Page } from "@playwright/test";
import {
  chatOfWorkspace,
  field,
  generalChannel,
  log,
  PHONE,
  reply,
  say,
  test,
} from "./chat";
import { expect, goTo, hydrated, reload } from "./fixtures";

const thread = (page: Page) =>
  page.getByRole("complementary", { name: "Thread" });
const replies = (page: Page) =>
  thread(page).getByRole("log", { name: "Antworten im Thread" });
const answer = (page: Page) =>
  thread(page).getByRole("textbox", { name: "Antworten" });

test("answers beside the channel, and the other one finds and reads it", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  const chat = chatOfWorkspace(member.workspace.id);
  say(member.userId, general, "Wer bringt den Riesling?");
  await member.signIn();
  await page.goto(member.project.path);
  const second = await elsewhere();
  await colleague.signIn(second);
  const theirs = await second.newPage();
  await theirs.goto(`${chat}/${general}`);

  const begin = log(theirs)
    .getByRole("article")
    .filter({ hasText: "Wer bringt den Riesling?" })
    .getByRole("button", { name: "Im Thread antworten" });
  await hydrated(begin);
  await begin.click();
  await expect(answer(theirs)).toBeFocused();
  await answer(theirs).fill("Den bringe ich mit");
  await answer(theirs).press("Enter");
  await expect(replies(theirs)).toContainText("Den bringe ich mit");
  await expect(log(theirs)).toContainText("1 Antwort");
  await expect(log(theirs)).not.toContainText("Den bringe ich mit");
  await answer(theirs).press("Escape");
  await expect(thread(theirs)).toHaveCount(0);
  await expect(
    log(theirs).getByRole("button", { name: /^1 Antwort/ }),
  ).toBeFocused();

  const inFrame = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: /^Chat/ });
  await expect(inFrame).toHaveAccessibleName(/1 ungelesen/);
  await page.bringToFront();
  await goTo(page, `${chat}/threads`);
  const entry = page
    .getByRole("navigation", { name: "Channels" })
    .getByRole("link", { name: /^Threads/ });
  await expect(entry).toHaveAccessibleName(/1 ungelesen/);
  const found = page
    .getByRole("main")
    .getByRole("link", { name: /Wer bringt den Riesling\?/ });
  await expect(found).toContainText("1 neue Antwort");
  await found.click();
  await expect(replies(page)).toContainText("Den bringe ich mit");
  await expect(entry).toHaveAccessibleName("Threads");
  await expect(inFrame).toHaveAccessibleName("Chat");

  await reload(page);
  await expect(replies(page)).toContainText("Den bringe ich mit");
  await page.goBack();
  await expect(page).toHaveURL(/\/chat\/threads$/);
  await expect(found).not.toContainText("neue");
});

test("is a page of its own on a phone, with a way back", async ({
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  const question = say(colleague.userId, general, "Wann kommt die Spedition?");
  reply(member.userId, question, "Um acht");
  const phone = await elsewhere(PHONE);
  await colleague.signIn(phone);
  const page = await phone.newPage();
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);

  const open = page.getByRole("button", { name: /^1 Antwort/ });
  await hydrated(open);
  await open.tap();
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Thread");
  await expect(replies(page)).toContainText("Um acht");
  await expect(field(page)).toBeHidden();
  await answer(page).fill("Dann bin ich da");
  await thread(page).getByRole("button", { name: "Senden" }).tap();
  await expect(replies(page)).toContainText("Dann bin ich da");

  await page.getByRole("link", { name: "Zurück zum Channel" }).tap();
  await expect(title).not.toHaveText("Thread");
  await expect(field(page)).toBeVisible();
  await expect(log(page)).toContainText("2 Antworten");
  await expect(log(page)).not.toContainText("Dann bin ich da");
  // The way back of the browser leads the same way.
  await page.goForward();
  await expect(title).toHaveText("Thread");
  await page.goBack();
  await expect(field(page)).toBeVisible();
});

test("leads through a long thread up to the message it hangs on", async ({
  page,
  member,
  colleague,
}) => {
  const general = generalChannel(member.workspace.id);
  const question = say(member.userId, general, "Was fehlt noch?");
  reply(colleague.userId, question, "Vorschlag", 200);
  await member.signIn();
  await page.goto(
    `${chatOfWorkspace(member.workspace.id)}/${general}?thread=${question}`,
  );
  await expect(log(page)).toContainText("200 Antworten");
  await expect(log(page).locator("[data-row]")).toHaveCount(1);
  await expect(replies(page)).toContainText("Vorschlag");

  const first = replies(page).getByText("Vorschlag 1", { exact: true });
  const root = replies(page).getByText("Was fehlt noch?");
  await expect(async () => {
    await replies(page).evaluate((box) => box.scrollTo(0, -box.scrollHeight));
    await expect(first).toBeInViewport({ timeout: 1_000 });
    // What was loaded above keeps the place, so the message can still be out of sight.
    await expect(root).toBeInViewport({ timeout: 1_000 });
  }).toPass();
});
