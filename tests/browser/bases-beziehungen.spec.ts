import { randomUUID } from "node:crypto";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

type Owner = { userId: string; workspace: { id: string; name: string } };

/** A base with two tables, wines linked to suppliers. */
function addBase(
  { userId, workspace }: Owner,
  [wines, suppliers] = [randomUUID(), randomUUID()],
) {
  const base = randomUUID();
  const [name, link] = [randomUUID(), randomUUID()];
  const place = `'${workspace.id}', '${base}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment ${workspace.name}');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${wines}', ${place}, 'Weine', 1), ('${suppliers}', ${place}, 'Lieferanten', 2);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, multiple) VALUES
  ('${name}', ${place}, '${wines}', 'Name', 'text', 1, NULL),
  (gen_random_uuid(), ${place}, '${suppliers}', 'Name', 'text', 1, NULL),
  ('${link}', ${place}, '${wines}', 'Lieferant', 'link', 2, false);
INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_kind, target_base_id, target_table_id)
  VALUES ('${link}', ${place}, '${wines}', 'entry', '${base}', '${suppliers}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));`);
  return `/workspaces/${workspace.id}/bases/${base}/tabellen`;
}

test("the relations show the tables, list the links and keep an arrangement", async ({
  member,
  page,
}) => {
  const tables = addBase(member);
  await member.signIn();
  await page.goto(tables.replace(/tabellen$/, "beziehungen"));

  await expect(
    page
      .getByRole("navigation", { name: "Bereiche der Base" })
      .getByRole("link", { name: "Beziehungen" }),
  ).toHaveAttribute("aria-current", "page");
  const list = page.getByRole("region", { name: /Verknüpfungen/ });
  await expect(list.getByRole("listitem")).toContainText(
    "Feld „Lieferant“, viele zu einem. Am anderen Ende nicht sichtbar",
  );

  const chart = page.getByRole("region", { name: /Schaubild/ });
  const head = chart.getByRole("link", { name: "Weine" });
  await hydrated(head);
  const card = chart.getByRole("group", { name: "Weine" });
  const before = (await card.boundingBox())!;
  await head.focus();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(
    page.getByRole("status").filter({ hasText: "verschoben" }),
  ).toHaveText("„Weine“ verschoben und gespeichert");

  await reload(page);
  await expect
    .poll(async () => Math.round((await card.boundingBox())!.y - before.y))
    .toBe(50);
  await expect(head).toHaveAttribute("href", new RegExp(`^${tables}/`));
});

test("a task shows the entry that links to it and leads there", async ({
  member,
  page,
}) => {
  const tables = addBase(member);
  const task = member.addTask("Verkostung");
  const [field, entry] = [randomUUID(), randomUUID()];
  sql(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, multiple)
  SELECT '${field}', workspace_id, base_id, id, 'Aufgabe', 'link', 3, true FROM app.base_table
   WHERE workspace_id = '${member.workspace.id}' AND name = 'Weine';
INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_kind)
  SELECT id, workspace_id, base_id, table_id, 'task' FROM app.base_field WHERE id = '${field}';
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  SELECT '${entry}', f.workspace_id, f.base_id, f.table_id, jsonb_build_object(f.id::text, 'Riesling'), 1
    FROM app.base_field f WHERE f.table_id = (SELECT table_id FROM app.base_field WHERE id = '${field}')
     AND f.name = 'Name';
INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_task_id, position, target_position)
  SELECT id, base_id, '${entry}', '${task.split("/").at(-1)}', 1, 1 FROM app.base_field WHERE id = '${field}';`);
  await member.signIn();
  await page.goto(task);

  await expect(page.getByText(`Weine in Sortiment`)).toBeVisible();
  const link = page.getByRole("link", { name: "Riesling" });
  await hydrated(link);
  await link.click();
  await expect(page).toHaveURL(
    new RegExp(`${tables}/[^/]+\\?eintrag=${entry}$`),
  );
});

test("a link with several on both sides is added and changed by keyboard alone", async ({
  member,
  page,
}) => {
  const [wines, suppliers] = [randomUUID(), randomUUID()];
  const tables = addBase(member, [wines, suppliers]);
  await member.signIn();
  await page.goto(tables.replace(/tabellen$/, "beziehungen"));

  const add = page.getByRole("button", { name: "Verknüpfung", exact: true });
  await hydrated(add);
  await add.focus();
  await page.keyboard.press("Enter");

  const create = page.getByRole("dialog", { name: "Verknüpfung anlegen" });
  const name = create.getByRole("textbox", { name: "Name des Felds" });
  await expect(
    create.getByRole("checkbox", { name: "Am anderen Ende zeigen" }),
  ).toBeChecked();
  await expect(name).toBeFocused();
  await page.keyboard.type("Bezugsquellen");
  await expect(
    create.getByRole("textbox", { name: "Name am anderen Ende" }),
  ).toHaveValue("Weine");
  await expect(create).toContainText(
    "Jeder Eintrag in „Weine“ kann mit mehreren Einträgen in „Lieferanten“ verknüpft sein, und jeder Eintrag in „Lieferanten“ mit mehreren in „Weine“.",
  );
  await page.keyboard.press("Enter");
  await expect(create).toBeHidden();
  await expect(add).toBeFocused();

  const list = page.getByRole("region", { name: /Verknüpfungen/ });
  const row = list
    .getByRole("listitem")
    .filter({ hasText: "Feld „Bezugsquellen“" });
  await expect(row).toContainText("viele zu vielen. Am anderen Ende: „Weine“");
  const chart = page.getByRole("region", { name: /Schaubild/ });
  await expect(
    chart.getByRole("button", { name: /^Bezugsquellen/ }),
  ).toBeVisible();

  const edit = row.getByRole("button", { name: /Bearbeiten/ });
  await edit.focus();
  await page.keyboard.press("Enter");
  const change = page.getByRole("dialog", { name: "Verknüpfung bearbeiten" });
  await expect(
    change.getByRole("textbox", { name: "Name des Felds" }),
  ).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Händler");
  await page.keyboard.press("Enter");
  await expect(change).toBeHidden();
  await expect(list).toContainText("Feld „Händler“");

  // Two targets, one of them new, without the mouse.
  sql(`INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  SELECT gen_random_uuid(), f.workspace_id, f.base_id, f.table_id, jsonb_build_object(f.id::text, v.name), v.n
    FROM app.base_field f JOIN app.base_table t ON t.id = f.table_id
    JOIN (VALUES ('Weine', 'Riesling', 1), ('Lieferanten', 'Kellerei Ahr', 1)) v(of, name, n) ON v.of = t.name
   WHERE f.workspace_id = '${member.workspace.id}' AND f.name = 'Name';`);
  await goTo(page, `${tables}/${wines}`);
  const cell = page.locator('[data-tip="Händler ändern"]');
  await hydrated(cell);
  await cell.focus();
  await page.keyboard.press("Enter");
  const links = page.getByRole("dialog", { name: "Händler" });
  const search = links.getByRole("combobox");
  await expect(search).toBeFocused();
  await expect(
    links.getByRole("option", { name: "Kellerei Ahr" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    links.getByRole("option", { name: "Kellerei Ahr", selected: true }),
  ).toBeVisible();
  await page.keyboard.type("Weingut Saar");
  await expect(
    links.getByRole("option", { name: "„Weingut Saar“ anlegen" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    links.getByRole("option", { name: "Weingut Saar", selected: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(links).toBeHidden();
  await expect(cell).toBeFocused();
  await expect(cell).toContainText("Kellerei Ahr");
  await expect(cell).toContainText("Weingut Saar");

  await goTo(page, `${tables}/${suppliers}`);
  await expect(
    page.getByRole("row").filter({ hasText: "Weingut Saar" }),
  ).toContainText("Riesling");
});
