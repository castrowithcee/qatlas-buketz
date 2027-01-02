import { expect, goTo, hydrated, test } from "./fixtures";

test("mentions a person who follows the bell to the comment", async ({
  page,
  member,
  colleague,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();

  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  const field = sheet.getByRole("textbox", { name: /Neuer Kommentar/ });
  // The editor has taken the place of the text field.
  await expect(field).toHaveAttribute("contenteditable", "true");
  await field.pressSequentially("Schau mal @Kol");
  const person = sheet.getByRole("option", { name: colleague.name });
  await expect(person).toBeVisible();
  // The same picture as in every other list.
  await expect(person.locator("[data-kind=account]")).toBeVisible();
  await field.press("Escape");
  await expect(sheet.getByRole("listbox")).toHaveCount(0);
  await expect(sheet).toBeVisible();
  // A new "@" opens the list again.
  await field.fill("");
  await field.pressSequentially("Schau mal @Koll");
  await expect(
    sheet.getByRole("option", { name: colleague.name }),
  ).toBeVisible();
  await field.press("Enter");
  await field.pressSequentially("danke");
  await sheet.getByRole("button", { name: "Senden", exact: true }).click();
  const written = sheet.getByRole("listitem").filter({ hasText: "danke" });
  // Not the input to change it, which holds the same.
  const shown = written.locator("[data-markdown]");
  await expect(shown).toHaveText(`Schau mal @${colleague.name} danke`);
  await expect(field).toHaveText("");
  // Changing it elsewhere keeps the mention.
  await written.getByRole("button", { name: "Kommentar bearbeiten" }).click();
  const change = written.getByRole("textbox", {
    name: "Kommentar",
    exact: true,
  });
  await expect(change).toHaveAttribute("contenteditable", "true");
  await expect(change).toBeFocused();
  await change.pressSequentially(" schön");
  await written.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(shown).toHaveText(`Schau mal @${colleague.name} danke schön`);
  // So that the mention is not in the first page of the comments.
  colleague.addComments(title, 21);

  // An open page that loses its session leaves for the sign-in and would abort the next navigation.
  await goTo(page, "about:blank");
  await page.context().clearCookies();
  await colleague.signIn();
  await page.goto("/");
  const bell = page
    .getByRole("banner")
    .getByRole("link", { name: /^Hinweise/ });
  await expect(bell).toHaveAccessibleName(/^Hinweise ?, 1 ungelesen$/);
  await hydrated(bell);
  await bell.click();
  const entry = page
    .getByRole("list", { name: "Hinweise" })
    .getByRole("link", { name: new RegExp(title) });
  await hydrated(entry);
  await entry.click();

  const comment = page.getByRole("listitem").filter({ hasText: "danke" });
  await expect(comment).toBeFocused();
  await expect(comment).toBeInViewport();
  await expect(bell).toHaveAccessibleName("Hinweise");
});
