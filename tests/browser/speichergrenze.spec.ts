import type { Page } from "@playwright/test";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";
import { chooseOption } from "./choose-option";

/** Chooses from a menu with the keyboard: the button in a row shows only below a mouse. */
async function choose(page: Page, button: string, item: string) {
  const trigger = page.getByRole("button", { name: button, exact: true });
  await hydrated(trigger);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test("refuses an upload beyond the storage limit and says why", async ({
  page,
  member,
}) => {
  sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.instance_admin (user_id) VALUES ('${member.userId}');`);
  const limitOn = (shown: Page) =>
    shown.getByRole("combobox", {
      name: `Grenze für ${member.workspace.name}`,
    });
  const limit = limitOn(page);
  try {
    await member.signIn();
    await page.goto("/admin");
    await choose(
      page,
      `Aktionen für ${member.workspace.name}`,
      "Speichergrenze ändern",
    );
    await expect(limit).toBeFocused();
    await expect(limit).toBeInViewport();

    // About 1 KB.
    await chooseOption(limit, "Eigener Wert …");
    const sheet = page.getByRole("dialog", { name: /^Grenze für / });
    await sheet.getByLabel("Grenze in GB").fill("0,000001");
    await sheet.getByRole("button", { name: "Übernehmen" }).click();
    await expect(sheet).toHaveCount(0);

    await page.goto(`${member.project.path}/dateien`);
    const chooser = page.waitForEvent("filechooser");
    await choose(page, "Hinzufügen", "Datei hochladen");
    await (
      await chooser
    ).setFiles({
      name: "gross.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(4096, "a"),
    });
    await expect(
      page.getByText("Der Workspace hat seine Speichergrenze erreicht."),
    ).toBeVisible();

    const admin = await openBeside(page, "/admin/speicher");
    await hydrated(limitOn(admin));
    await chooseOption(limitOn(admin), "Ohne Grenze");
    await expect(admin.getByText("Gespeichert.")).toBeVisible();
  } finally {
    // Also after a failure: no limit and no admin stay behind.
    sql(`DELETE FROM app.workspace_storage_limit WHERE workspace_id = '${member.workspace.id}';
DELETE FROM app.instance_admin WHERE user_id = '${member.userId}';`);
  }
});
