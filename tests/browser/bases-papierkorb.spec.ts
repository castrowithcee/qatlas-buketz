import { randomUUID } from "node:crypto";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

type Owner = { userId: string; workspace: { id: string; name: string } };

/** A base the account manages, with one table, a name, a number and one entry. */
function addBase({ userId, workspace }: Owner) {
  const [base, table, name, price, entry] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${name}', ${place}, 'Name', 'text', 1, NULL), ('${price}', ${place}, 'Preis', 'number', 2, 'plain');
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entry}', ${place}, '{"${name}":"Bohrer","${price}":42}', 1);`);
  return {
    path: `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
    value: `${entry}:${price}`,
  };
}

test("deletes a field after its preview and restores it with its values, by keyboard", async ({
  page,
  member,
}) => {
  const base = addBase(member);
  await member.signIn();
  await page.goto(`${base.path}/felder`);
  const main = page.getByRole("main");
  const fields = main.getByRole("list", { name: "Felder" });

  const actions = main.getByRole("button", { name: "Aktionen für Feld Preis" });
  await hydrated(actions);
  await actions.press("Enter");
  await page
    .getByRole("menuitem", { name: "Löschen", exact: true })
    .press("Enter");
  const sheet = page.getByRole("dialog", { name: "Feld „Preis“ löschen?" });
  await expect(sheet).toContainText("1 Eintrag hat darin");
  await expect(sheet).toContainText("Papierkorb");
  await sheet
    .getByRole("button", { name: "Löschen", exact: true })
    .press("Enter");
  await expect(sheet).toBeHidden();
  await expect(
    fields.getByRole("listitem").filter({ hasText: "Preis" }),
  ).toHaveCount(0);

  await goTo(page, "/papierkorb?art=bases");
  const restore = page
    .getByRole("list", { name: "Treffer" })
    .getByRole("button", { name: "Wiederherstellen: Preis", exact: true });
  await hydrated(restore);
  await restore.press("Enter");
  await expect(main).toContainText("wiederhergestellt");

  await goTo(page, base.path);
  await expect(
    page.getByRole("table").locator(`[data-cell="${base.value}"]`),
  ).toContainText("42");
});
