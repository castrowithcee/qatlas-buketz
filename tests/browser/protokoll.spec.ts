import { expect, goTo, hydrated, ownerWithTotp, sql, test } from "./fixtures";

/** Deletes the tasks as this account, in one step, so that they make one line of the audit log. */
function deleteAs(userId: string, workspaceId: string, titles: string[]) {
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${userId}', true);
UPDATE app.task SET deleted_at = now(), deleted_with = id
 WHERE workspace_id = '${workspaceId}' AND title IN (${titles.map((title) => `'${title}'`).join(",")});
COMMIT;`);
}

for (const width of [375, 1280]) {
  // The wide run takes the keyboard.
  const byKeyboard = width === 1280;
  test(`searches the audit log and restores from a line at ${width} pixels`, async ({
    page,
    member,
  }) => {
    const { workspace, project } = member;
    await ownerWithTotp(member.userId, workspace.id);
    const titles = [`Angebot ${workspace.name}`, `Vertrag ${workspace.name}`];
    for (const title of titles) member.addTask(title);
    deleteAs(member.userId, workspace.id, titles);
    const beside = member.addProject(`Nebenan ${workspace.name}`);
    const other = `Rechnung ${workspace.name}`;
    member.addTask(other, { to: [beside.id] });
    deleteAs(member.userId, workspace.id, [other]);

    await page.setViewportSize({ width, height: 800 });
    await member.signIn();
    await page.goto(`/workspaces/${workspace.id}/protokoll`);
    const both = page.getByRole("button", { name: /hat 2 Aufgaben gelöscht/ });
    const single = page.getByRole("button", { name: /Rechnung/ });
    await expect(both).toBeVisible();
    await expect(single).toBeVisible();

    const search = page.getByRole("searchbox", {
      name: "Protokoll durchsuchen",
    });
    await hydrated(both);
    await search.fill(`Nichts ${workspace.name}`);
    await expect(page.getByText("Nichts gefunden")).toBeVisible();
    await search.fill(titles[1]!);
    await expect(page).toHaveURL(/suche=/);
    await expect(both).toBeVisible();
    await expect(single).toHaveCount(0);
    await expect(both).toContainText("App");

    await expect(both).toHaveAttribute("aria-expanded", "false");
    if (byKeyboard) {
      await both.focus();
      await page.keyboard.press("Enter");
    } else await both.click();
    await expect(both).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("App, angemeldet als Browser")).toBeVisible();
    const contents = page.getByRole("list", { name: "Betroffene Inhalte" });
    for (const title of titles) await expect(contents).toContainText(title);

    const all = page.getByRole("button", { name: "Alles wiederherstellen" });
    if (byKeyboard) {
      await all.focus();
      await page.keyboard.press("Enter");
    } else await all.click();
    await expect(page.getByText("2 von 2 wiederhergestellt.")).toBeVisible();
    await expect(all).toHaveCount(0);

    await goTo(page, project.path);
    for (const title of titles) {
      await expect(page.getByRole("link", { name: title })).toBeVisible();
    }
  });
}
