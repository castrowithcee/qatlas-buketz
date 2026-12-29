import { baseUrl } from "../integration/stack";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";
import { chooseOption } from "./choose-option";
import { saveMark } from "./save-mark";

/** Every administration asks for a confirmed second factor. */
function confirmTotp(userId: string) {
  sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';`);
}

for (const width of [375, 1280]) {
  test(`creates, gives, narrows and deletes a role at ${width} pixels`, async ({
    browser,
    page,
    member,
    colleague,
  }) => {
    const { workspace } = member;
    sql(
      `UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner') WHERE workspace_id = '${workspace.id}' AND user_id = '${member.userId}';`,
    );
    confirmTotp(member.userId);
    confirmTotp(colleague.userId);
    const name = "Gruppenpflege";
    const base = `/workspaces/${workspace.id}`;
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
    const context = await browser.newContext({
      baseURL: baseUrl,
      viewport: { width, height: 800 },
    });
    await colleague.signIn(context);
    const other = await context.newPage();

    // Create with the keyboard alone.
    await page.goto(`${base}/rollen`);
    const create = page.getByRole("button", { name: "Neue Rolle" });
    await hydrated(create);
    await create.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Neue Rolle" });
    await sheet.getByRole("textbox", { name: "Name" }).fill(name);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/rollen\/[0-9a-f-]{36}$/);
    const rolePage = page.url();
    const right = page.getByRole("checkbox", { name: "Gruppen verwalten" });
    await hydrated(right);
    await right.focus();
    await page.keyboard.press("Space");
    await expect(right).toBeChecked();
    const save = page.getByRole("button", { name: "Speichern" });
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Gespeichert.")).toBeVisible();
    await noOverflow();

    await goTo(page, `${base}/mitglieder`);
    const choice = page.getByRole("combobox", {
      name: `Rolle von ${colleague.name}`,
    });
    await hydrated(choice);
    await chooseOption(choice, name);
    // The role has fewer permissions than the one of a member.
    await page
      .getByRole("dialog", { name: "Rolle ändern" })
      .getByRole("button", { name: "Rolle ändern" })
      .click();
    await expect(choice).toHaveText(name);
    // The list shows the choice before the server has it.
    await expect(saveMark(page)).toHaveCount(1);
    await noOverflow();

    await other.goto(`${base}/gruppen`);
    const newGroup = other.getByRole("button", { name: "Neue Gruppe" });
    await expect(newGroup).toBeVisible();
    const readOnly = other
      .getByText("Nur lesen", { exact: true })
      .filter({ visible: true });
    const kind = other
      .getByText("Verwaltung", { exact: true })
      .filter({ visible: true });
    await expect(kind).toHaveCount(1);
    // With this right alone the rest is still there to read.
    await goTo(other, `${base}/felder`);
    await expect(kind).toHaveCount(0);
    await expect(readOnly.first()).toBeVisible();
    await goTo(other, `${base}/gruppen`);

    await goTo(page, rolePage);
    await hydrated(right);
    await right.uncheck();
    await save.click();
    const confirm = page.getByRole("dialog", { name: "Rechte entziehen" });
    await expect(confirm).toContainText("1 Person");
    await confirm.getByRole("button", { name: "Rechte entziehen" }).click();
    await expect(page.getByText("Gespeichert.")).toBeVisible();

    await reload(other);
    await expect(other.getByRole("heading", { name: "Gruppen" })).toBeVisible();
    await expect(newGroup).toHaveCount(0);
    await expect(readOnly).toHaveCount(1);

    const menu = page.getByRole("button", { name: `Aktionen für ${name}` });
    await hydrated(menu);
    await menu.click();
    await page.getByRole("menuitem", { name: "Rolle löschen…" }).click();
    const remove = page.getByRole("dialog", { name: "Rolle löschen" });
    await expect(remove).toContainText("1 Person");
    await chooseOption(
      remove.getByRole("combobox", { name: "Ersatzrolle" }),
      "Mitglied",
    );
    await remove.getByRole("button", { name: "Löschen" }).click();
    await expect(page).toHaveURL(/\/rollen$/);
    await expect(page.getByRole("link", { name })).toHaveCount(0);
    await noOverflow();
    await context.close();
  });
}
