import { randomUUID } from "node:crypto";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";

type Owner = { userId: string; workspace: { id: string; name: string } };

/** A base the account sees, with a table of two entries. */
function addBase({ userId, workspace }: Owner) {
  const [base, table, name, note, first, second] = Array.from(
    { length: 6 },
    () => randomUUID(),
  );
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${name}', ${place}, 'Name', 'text', 1), ('${note}', ${place}, 'Notiz', 'text', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ('${first}', ${place}, '{"${name}":"Bohrer","${note}":"Ersatzkoffer"}', 1),
  ('${second}', ${place}, '{"${name}":"Säge"}', 2);`);
  return {
    path: `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
    entry: first!,
    /** A filter that only the other entry fits. */
    filter: JSON.stringify(["all", [name, "contains", "Säge"]]),
  };
}

test("finds an entry of a base and opens it, by keyboard", async ({
  page,
  member,
}) => {
  const base = addBase(member);
  await member.signIn();
  await page.goto("/suche");
  const input = page.getByRole("textbox", { name: "Alles durchsuchen" });
  await hydrated(input);
  await input.focus();
  await page.keyboard.type("Ersatzkoffer");
  await expect(page).toHaveURL(/\?q=Ersatzkoffer$/);
  const hits = page.getByRole("list", { name: "Treffer" });
  await expect(hits.locator("[data-hit]")).toHaveText(["Eintrag: Bohrer"]);
  await expect(hits).toContainText("Geräte");
  await expect(hits).toContainText("Notiz");
  await page.getByRole("button", { name: /^Bases 1$/ }).press("Enter");
  await expect(page).toHaveURL(/art=bases/);

  await input.press("ArrowDown");
  await expect(hits.locator("[data-hit]")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${base.path}\\?eintrag=`));
  // Opened by its address it is a whole page.
  const name = page.getByRole("heading", { name: "Bohrer", exact: true });
  await expect(name).toBeVisible();
  await expect(page.getByRole("main")).toContainText("Ersatzkoffer");
  await page.getByRole("link", { name: "Schließen" }).press("Enter");
  await expect(name).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${base.path}$`));

  // A filter that hides it does not matter, and one that is not there is told the same way as a foreign one.
  const filtered = await openBeside(
    page,
    `${base.path}?filter=${encodeURIComponent(base.filter)}&eintrag=${base.entry}`,
  );
  await expect(
    filtered.getByRole("heading", { name: "Bohrer", exact: true }),
  ).toBeVisible();
  const missing = await openBeside(
    page,
    `${base.path}?eintrag=${randomUUID()}`,
  );
  await expect(missing.getByRole("region", { name: "Ergebnis" })).toContainText(
    "gibt es hier nicht",
  );
  await expect(missing.getByRole("table")).toBeVisible();
});
