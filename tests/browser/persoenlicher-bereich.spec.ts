import { randomUUID } from "node:crypto";
import { choosePlace, expect, goTo, hydrated, sql, test } from "./fixtures";

test("opens the own area, writes a page, invites and takes a team page in", async ({
  page,
  member,
  colleague,
}) => {
  const teamspace = randomUUID();
  const workspace = member.workspace.id;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  sql(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace}', 'Team');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${teamspace}', '${workspace}', 'teamspace', user_id, ${role("project_editor")}
    FROM app.workspace_member WHERE workspace_id = '${workspace}';`);
  await member.signIn();
  await page.goto(member.project.path);

  // By keyboard alone.
  const entry = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: "Persönlicher Bereich" });
  await hydrated(entry);
  await entry.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/persoenlich\/[0-9a-f-]{36}$/);
  const area = new URL(page.url()).pathname;

  const add = page.getByRole("button", { name: "Anlegen", exact: true });
  await hydrated(add);
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Seite" })).toBeFocused();
  await page.keyboard.press("Enter");
  const title = page.getByLabel("Titel", { exact: true });
  await hydrated(title);
  await title.fill("Notiz");
  await title.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Notiz", exact: true }),
  ).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Inhalt der Seite" });
  await editor.click();
  await page.keyboard.type("Nur für mich");
  await expect(editor).toContainText("Nur für mich");

  // A team page is copied in by whoever edits it. When it moves in, who loses it is named.
  await goTo(page, `/workspaces/${workspace}/wissen/${teamspace}/seiten/neu`);
  await hydrated(title);
  await title.fill("Teamseite");
  await title.press("Enter");
  const menu = page
    .getByRole("main")
    .getByRole("button", { name: "Aktionen für Teamseite" });
  await hydrated(menu);
  const sheet = page.getByRole("dialog", { name: /^„Teamseite“/ });
  const choose = async () => {
    await menu.click();
    await page
      .getByRole("menuitem", { name: "An anderen Ort verschieben" })
      .click();
    await choosePlace(
      sheet,
      "Neuer Ort",
      "Persönlicher Bereich (Nur für dich)",
    );
    await sheet.getByRole("button", { name: "Weiter" }).click();
  };
  await choose();
  await expect(sheet).toContainText("verschiebt nur, wer");
  await sheet.getByRole("button", { name: "Kopieren" }).click();
  await expect(
    page.getByText(/^„Teamseite“ ist nach .* kopiert\.$/),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/wissen/${teamspace}/seiten/.+`));

  // Whoever manages the teamspace moves it.
  sql(`UPDATE app.place_member SET role_id = ${role("project_manager")}
    WHERE place_id = '${teamspace}' AND user_id = '${member.userId}';`);
  await choose();
  await expect(
    sheet.getByRole("list", { name: "Verlieren Zugriff" }),
  ).toContainText(colleague.name);
  await sheet.getByRole("button", { name: "Jetzt verschieben" }).click();
  await expect(page).toHaveURL(new RegExp(`${area}/seiten/.+`));

  await goTo(page, `${area}/einstellungen/personen`);
  const who = page.getByLabel("Person hinzufügen", { exact: true });
  await hydrated(who);
  await who.fill(colleague.email);
  await who.press("Enter");
  await page.getByRole("button", { name: "Zugriff bestätigen" }).press("Enter");
  await expect(page.getByText("Person hinzugefügt.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Zugriff" })).toContainText(
    colleague.name,
  );
});
