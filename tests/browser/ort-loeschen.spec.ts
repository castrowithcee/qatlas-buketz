import { expect, hydrated, openBeside, sql, test } from "./fixtures";

const DRAFT = "Halb fertig";

for (const width of [375, 1280]) {
  test(`deletes a project and brings it back at ${width} pixels`, async ({
    page,
    member,
  }) => {
    const { project, workspace } = member;
    await page.setViewportSize({ width, height: 800 });
    sql(
      `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${member.userId}';`,
    );
    const title = `Aufgabe ${workspace.name}`;
    const task = member.addTask(title);
    await member.signIn();

    const list = await openBeside(page, project.path);
    await expect(list.getByRole("link", { name: title })).toBeVisible();
    const writing = await openBeside(page, task);
    const comment = writing.getByRole("textbox", { name: "Neuer Kommentar" });
    await expect(comment).toHaveAttribute("contenteditable", "true");
    await comment.fill(DRAFT);

    await page.goto(`${project.path}/einstellungen`);
    const opener = page
      .getByRole("main")
      .getByRole("button", { name: "Löschen", exact: true });
    await hydrated(opener);
    await opener.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", {
      name: `Projekt „${project.name}“ löschen?`,
    });
    await expect(sheet).toContainText("Das Projekt enthält 1 Aufgabe.");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await expect(sheet).toContainText("Das Projekt enthält 1 Aufgabe.");
    await expect(sheet.getByRole("textbox")).toHaveCount(0);
    // Right after opening, the enter key deletes nothing.
    await page.keyboard.press("Enter");
    member.addTask(`Zweite ${workspace.name}`);
    const confirm = sheet.getByRole("button", { name: "Löschen", exact: true });
    await confirm.click();
    await expect(sheet.getByRole("alert")).toContainText("inzwischen");
    await expect(sheet).toContainText("Das Projekt enthält 2 Aufgaben.");
    await confirm.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      new RegExp(`/workspaces/${workspace.id}/projekte$`),
    );
    await expect(
      page.getByText(`Projekt „${project.name}“ gelöscht.`),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: project.name })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Nicht mehr verfügbar" }),
    ).toHaveCount(0);

    for (const window of [list, writing]) {
      await expect(
        window
          .getByRole("main")
          .getByRole("heading", { name: "Nicht mehr verfügbar" }),
      ).toBeVisible();
    }
    await expect(
      writing.getByRole("textbox", { name: "Kommentar", exact: true }),
    ).toHaveValue(DRAFT);

    // In a window of its own: this one may still be loading what is left.
    const trash = await openBeside(page, "/papierkorb");
    const row = trash
      .getByRole("list", { name: "Treffer" })
      .getByRole("listitem")
      .filter({ hasText: project.name });
    await expect(row).toContainText("Noch 30 Tage");
    const restore = row.getByRole("button", {
      name: `Wiederherstellen: ${project.name}`,
    });
    await expect(row.getByRole("button")).toHaveCount(1);
    await hydrated(restore);
    await restore.click();
    await expect(row).toHaveCount(0);
    // The window without a text of its own shows the project again by itself.
    await expect(list.getByRole("link", { name: title })).toBeVisible();
    await trash.getByRole("link", { name: "Öffnen", exact: true }).click();
    await expect(trash.getByRole("link", { name: title })).toBeVisible();
  });
}
