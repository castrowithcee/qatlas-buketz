import { expect, goTo, hydrated, ownerWithTotp, test } from "./fixtures";

test("deletes a new field with two clicks and restores it from the trash", async ({
  page,
  member,
}) => {
  await ownerWithTotp(member.userId, member.workspace.id);
  await member.signIn();
  await goTo(page, `/workspaces/${member.workspace.id}/felder`);
  const add = page.getByRole("button", { name: "Feld", exact: true });
  await hydrated(add);
  await add.click();
  await page
    .getByRole("textbox", { name: "Name des neuen Eintrags" })
    .fill("Vertan");
  await page.getByRole("button", { name: "Anlegen" }).click();
  const menu = page.getByRole("button", {
    name: "Aktionen für Vertan",
    exact: true,
  });
  await menu.click();
  await page.getByRole("menuitem", { name: "Löschen", exact: true }).click();
  await expect(menu).toHaveCount(0);

  await goTo(page, "/papierkorb");
  const restore = page.getByRole("button", {
    name: /^Wiederherstellen.*Vertan/,
  });
  await hydrated(restore);
  await restore.click();
  await expect(page.getByText("ist wiederhergestellt.")).toBeVisible();
  await goTo(page, `/workspaces/${member.workspace.id}/felder`);
  await expect(menu).toBeVisible();
});
