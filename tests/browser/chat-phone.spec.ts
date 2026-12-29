import { chatOfWorkspace, generalChannel, log, PHONE, say, test } from "./chat";
import { expect, hydrated } from "./fixtures";
import { lift } from "./touch";

test.use(PHONE);

test("keeps the search behind Mehr, where the bar has the chat", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(chatOfWorkspace(member.workspace.id));
  const bar = page.getByRole("list", { name: "Menüleiste" });
  await expect(bar.getByRole("link", { name: /^Chat/ })).toBeVisible();
  const more = bar.getByRole("button", { name: /^Mehr/ });
  await hydrated(more);
  await more.tap();
  await page
    .getByRole("dialog", { name: "Mehr" })
    .getByRole("link", { name: "Suchen", exact: true })
    .tap();
  await expect(page).toHaveURL(/\/suche$/);
});

test("opens the menu of a message with a finger that rests on it", async ({
  page,
  member,
  colleague,
}) => {
  const general = generalChannel(member.workspace.id);
  say(colleague.userId, general, "Halt mich");
  await member.signIn();
  // So that the rest of the finger takes no time of the test.
  await page.clock.install();
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);
  const message = log(page).getByText("Halt mich");
  await expect(message).toBeVisible();
  const copy = page.getByRole("menuitem", { name: "Text kopieren" });
  await expect(copy).toBeHidden();

  await message.dispatchEvent("pointerdown", {
    pointerType: "touch",
    isPrimary: true,
    bubbles: true,
  });
  await page.clock.fastForward(1_000);
  await lift(message);
  await expect(copy).toBeVisible();
});
