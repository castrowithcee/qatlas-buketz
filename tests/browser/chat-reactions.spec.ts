import { chatOfWorkspace, generalChannel, log, say, test } from "./chat";
import { expect, hydrated } from "./fixtures";

test("reacts with a found emoji, and the other one sees it and joins", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  const general = generalChannel(member.workspace.id);
  const channel = `${chatOfWorkspace(member.workspace.id)}/${general}`;
  say(colleague.userId, general, "Der Wein ist da");
  await member.signIn();
  await page.goto(channel);
  const second = await elsewhere();
  await colleague.signIn(second);
  const theirs = await second.newPage();
  await theirs.goto(channel);

  const mine = log(page)
    .getByRole("article")
    .filter({ hasText: "Der Wein ist da" });
  await hydrated(mine.getByRole("button", { name: "Alle Emojis" }));
  await mine.hover();
  await mine.getByRole("button", { name: "Alle Emojis" }).click();
  const picker = page.getByRole("dialog", { name: "Reaktion wählen" });
  const search = picker.getByRole("searchbox", { name: "Emoji suchen" });
  await expect(search).toBeFocused();
  await search.fill("Konfetti");
  const found = picker.getByRole("button", { name: "Konfettibombe" });
  await expect(found).toBeVisible();
  await search.press("ArrowDown");
  await search.press("Escape");
  await expect(picker).toHaveCount(0);
  await mine.hover();
  await mine.getByRole("button", { name: "Alle Emojis" }).click();
  await search.fill("Konfettibombe");
  await expect(found).toBeVisible();
  await search.press("Enter");
  await expect(picker).toHaveCount(0);
  const own = mine.locator("[data-reaction]");
  await expect(own).toHaveText("🎉1");
  await expect(own).toHaveAttribute("aria-pressed", "true");

  const other = log(theirs).locator("[data-reaction]");
  await expect(other).toHaveText("🎉1");
  await expect(other).toHaveAttribute("aria-pressed", "false");
  await other.hover();
  await expect(log(theirs).locator("[data-reaction-people]")).toBeVisible();
  await other.click();
  await expect(other).toHaveText("🎉2");
  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(own).toHaveText("🎉2");
});
