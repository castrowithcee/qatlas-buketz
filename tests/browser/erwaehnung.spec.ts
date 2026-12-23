import { expect, hydrated, test } from "./fixtures";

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
  await hydrated(field);
  await field.pressSequentially("Schau mal @Kol");
  await expect(
    sheet.getByRole("option", { name: colleague.name }),
  ).toBeVisible();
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
  await expect(sheet.getByText(`@${colleague.name}`)).toBeVisible();
  // So that the mention is not in the first page of the comments.
  colleague.addComments(title, 21);

  // An open page that loses its session leaves for the sign-in and would abort the next navigation.
  await page.goto("about:blank");
  await page.context().clearCookies();
  await colleague.signIn();
  await page.goto("/");
  const bell = page
    .getByRole("navigation", { name: "Hauptnavigation" })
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
