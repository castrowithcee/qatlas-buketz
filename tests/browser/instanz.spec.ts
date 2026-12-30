import { randomUUID } from "node:crypto";
import { expect, hydrated, reload, sql, test } from "./fixtures";

for (const width of [375, 1280]) {
  test(`manages accounts of the instance at ${width} pixels`, async ({
    page,
    member,
  }) => {
    const id = randomUUID();
    const name = `Konto-${id.slice(0, 8)}`;
    sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.instance_admin (user_id) VALUES ('${member.userId}');
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', '${name}', '${name}@qatlas-one.test', true);`);
    try {
      const noOverflow = async () =>
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ).toBe(0);
      await page.setViewportSize({ width, height: 800 });
      await member.signIn();

      for (const path of [
        "",
        "/uebersicht",
        "/speicher",
        "/protokoll",
        "/einstellungen",
        "/anmeldung",
        "/virenscan",
      ]) {
        await page.goto(`/admin${path}`);
        await noOverflow();
      }

      await page.goto(
        `/admin/konten?suche=${encodeURIComponent(member.email)}`,
      );
      const own = page.getByRole("button", { name: "Aktionen für Browser" });
      await hydrated(own);
      await own.click();
      await expect(
        page.getByRole("menuitem", { name: "Passwort zurücksetzen" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: /Sperren|Löschen/ }),
      ).toHaveCount(0);

      await page.goto("/admin/konten");
      const search = page.getByRole("searchbox", { name: "Konto suchen" });
      await hydrated(search);
      await search.fill(name);
      await expect(page).toHaveURL(new RegExp(`suche=${name}`));
      const menu = page.getByRole("button", { name: `Aktionen für ${name}` });
      await hydrated(menu);
      // Lock with the keyboard alone.
      await menu.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Sperren…" }).press("Enter");
      await page
        .getByRole("dialog", { name: "Konto sperren" })
        .getByRole("button", { name: "Jetzt sperren" })
        .press("Enter");
      await expect(page.getByText("Das Konto ist gesperrt.")).toBeVisible();
      await noOverflow();

      await reload(page);
      await hydrated(menu);
      await menu.click();
      await page.getByRole("menuitem", { name: "Löschen…" }).click();
      const sheet = page.getByRole("dialog", { name: "Konto löschen" });
      await expect(sheet).toContainText("Gelöschtes Konto");
      await sheet
        .getByRole("checkbox", { name: `Ich will ${name} endgültig löschen` })
        .check();
      await sheet.getByRole("button", { name: "Endgültig löschen" }).click();
      await expect(page.getByText("Das Konto ist gelöscht.")).toBeVisible();

      // Search, filter and an opened row of the log, the row with the keyboard.
      await page.goto("/admin/protokoll?art=accounts");
      const art = page.getByRole("button", { name: /Art:/ });
      await hydrated(art);
      const logSearch = page.getByRole("searchbox", {
        name: "Protokoll durchsuchen",
      });
      await logSearch.fill("Browser");
      await expect(page).toHaveURL(/suche=Browser/);
      await logSearch.fill("");
      await expect(page).not.toHaveURL(/suche=/);
      await art.click();
      await page
        .getByRole("menuitemcheckbox", { name: "Einstellungen" })
        .click();
      await expect(page).toHaveURL(/art=accounts&art=settings/);
      await page.keyboard.press("Escape");
      const entry = page
        .getByRole("button", { name: /Gelöschtes Konto gelöscht/ })
        .first();
      await entry.focus();
      await page.keyboard.press("Enter");
      await expect(entry).toHaveAttribute("aria-expanded", "true");
      await expect(
        page.getByText("Zeit", { exact: true }).last(),
      ).toBeVisible();
      await noOverflow();
    } finally {
      sql(`DELETE FROM app.account_event WHERE target_id = '${id}';
DELETE FROM app.instance_admin WHERE user_id = '${member.userId}';
DELETE FROM app.auth_user WHERE id = '${id}';`);
    }
  });
}
