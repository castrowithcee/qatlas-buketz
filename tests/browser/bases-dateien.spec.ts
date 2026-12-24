import { randomUUID } from "node:crypto";
import { psql } from "../integration/stack";
import { expect, hydrated, sql, test } from "./fixtures";

/** One transparent pixel. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("gives an entry an image, picks it again and removes it", async ({
  page,
  member,
}) => {
  const { userId, workspace } = member;
  const [base, table, name, image, entry] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${name}', ${place}, 'Name', 'text', 1), ('${image}', ${place}, 'Bild', 'file', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entry}', ${place}, '{"${name}": "Bohrer"}', 1);`);

  await member.signIn();
  await page.goto(
    `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
  );
  const cell = page
    .getByRole("table")
    .locator(`[data-cell="${entry}:${image}"]`);
  const sheet = page.getByRole("dialog", { name: "Dateien", exact: true });
  const picture = cell.getByRole("img", { name: "etikett.png" });
  const remove = sheet.getByRole("button", {
    name: "Entfernen: „etikett.png“",
  });

  await hydrated(cell);
  await cell.click();
  await sheet.getByLabel("Dateien zum Hochladen").setInputFiles({
    name: "etikett.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  // The scan may still run; the entry follows it by itself.
  await expect(remove).toBeVisible();
  await sheet.getByRole("button", { name: "Schließen", exact: true }).click();
  await expect(cell).toBeFocused();
  await expect(picture).toBeVisible();

  // The list to choose from comes from the search, which follows a moment later.
  await expect
    .poll(
      () =>
        psql(
          "postgres",
          `SELECT count(*) FROM app.search_entry WHERE workspace_id = '${workspace.id}' AND kind = 'file'`,
        ),
      { timeout: 30_000 },
    )
    .toBe("1");
  await cell.press("Enter");
  await remove.click();
  await expect(remove).toHaveCount(0);
  await sheet
    .getByRole("list", { name: "Vorhandene Dateien" })
    .getByRole("button", { name: "etikett.png" })
    .click();
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(remove).toHaveCount(0);
  await sheet.getByRole("button", { name: "Schließen", exact: true }).click();
  await expect(picture).toHaveCount(0);
});
