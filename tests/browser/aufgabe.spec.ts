import { expect, hydrated, test } from "./fixtures";

test("creates a task and changes its title", async ({ page, member }) => {
  await member.signIn();
  await page.goto(member.project.path);
  const title = `Neu ${member.workspace.name}`;
  const changed = `Geändert ${member.workspace.name}`;

  const add = page.getByRole("link", { name: "Aufgabe", exact: true });
  await hydrated(add);
  await add.click();
  const form = page.getByRole("dialog", { name: "Neue Aufgabe" });
  await form.getByLabel("Titel", { exact: true }).fill(title);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(
    form.getByRole("link", { name: "Aufgabe öffnen" }),
  ).toBeVisible();
  await form.getByRole("button", { name: "Schließen" }).click();

  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  const edit = sheet.getByRole("button", { name: "Titel bearbeiten" });
  await hydrated(edit);
  await edit.click();
  await sheet.getByRole("textbox", { name: "Titel" }).fill(changed);
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet.getByText("Vom Server bestätigt")).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
});
