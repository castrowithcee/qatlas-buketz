import { expect, hydrated, reload, sql, test } from "./fixtures";

test("shows an owner the overview of the workspace", async ({
  page,
  member,
}) => {
  const { id } = member.workspace;
  sql(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE workspace_id = '${id}' AND user_id = '${member.userId}';`);
  // Now instead of within the minute in which the worker looks. Its lock, so that it is not at it.
  sql(`BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('workspace-usage:${id}', 0)) \\g /dev/null
DELETE FROM app.workspace_usage WHERE workspace_id = '${id}';
SELECT app.refresh_workspace_usage('${id}') \\g /dev/null
COMMIT;`);
  await member.signIn();
  await page.goto(member.project.path);

  await page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: "Einstellungen", exact: true })
    .click();
  const entry = page.getByRole("link", { name: "Übersicht", exact: true });
  await hydrated(entry);
  await entry.click();
  await expect(page).toHaveURL(/\/einstellungen\/uebersicht$/);
  await expect(
    page.getByRole("definition").filter({ hasText: /^1$/ }),
  ).toHaveCount(2);
  await expect(
    page.getByRole("row", { name: /Aktive Mitglieder/ }),
  ).toContainText("Zu wenige Personen für eine Angabe");

  const outside = page.getByRole("heading", { name: "Zugriff von außen" });
  await expect(outside).toBeVisible();
  const invitations = page.getByRole("link", { name: /Offene Einladungen/ });
  await expect(invitations).toHaveAttribute("href", /\/mitglieder$/);
  await expect(
    page.getByRole("link", { name: /Externe mit Konto/ }),
  ).toHaveAttribute("href", /\/zugriffe\?sicht=externe$/);
  await expect(
    page.getByRole("link", { name: /Öffentliche Links/ }),
  ).toHaveAttribute("href", /\/zugriffe\?sicht=links$/);

  await page.setViewportSize({ width: 375, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  await reload(page);
  await expect(
    page.getByRole("row", { name: /Persönliche Bereiche/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);
  await page.addStyleTag({ content: ":root { font-size: 200% }" });
  await invitations.focus();
  await expect(invitations).toBeFocused();
});

test("hides the overview from an ordinary member", async ({ page, member }) => {
  await member.signIn();
  const settings = `/workspaces/${member.workspace.id}/einstellungen`;
  await page.goto(`${settings}/export`);
  await expect(
    page.getByRole("link", { name: "Export", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Übersicht", exact: true }),
  ).toHaveCount(0);
  // The same as the general settings, which take a right of their own.
  for (const path of [settings, `${settings}/uebersicht`]) {
    expect((await page.goto(path))?.status(), path).toBe(404);
  }
});
