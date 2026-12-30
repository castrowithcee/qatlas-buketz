import { randomUUID } from "node:crypto";
import { listOf, personIn, typePerson } from "./choose-option";
import { expect, hydrated, reload, sql, test } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

for (const { screen, size } of SCREENS) {
  test(`assigns a task by keyboard, on ${screen}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize(size);
    const address = member.addTask(`Zuweisen ${member.workspace.name}`);
    await member.signIn();
    await page.goto(address);
    const main = page.getByRole("main");
    const add = main.getByRole("button", { name: "Angabe", exact: true });
    await hydrated(add);
    await add.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Zuständig" }).focus();
    await page.keyboard.press("Enter");
    const person = main.locator('[data-tip="Zuständig ändern"]');
    const list = await listOf(person);
    await expect(list.getByRole("searchbox")).toBeFocused();
    await expect(list.getByRole("option").first()).toHaveText("Leer");
    // Without a text the own account comes first.
    await expect(
      personIn(list, "Browser").or(personIn(list, colleague.name)),
    ).toHaveCount(2);
    await expect(list.getByRole("option").nth(1)).toContainText("Browser");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(person).toBeFocused();

    await typePerson(person, colleague.name);
    await expect(saveMark(main).first()).toBeAttached();
    await reload(page);
    await expect(person).toContainText(colleague.name);

    // Those chosen last come right after the own account.
    await hydrated(person);
    await person.click();
    await listOf(person);
    await expect(list.getByRole("group", { name: "Zuletzt" })).toContainText(
      colleague.name,
    );
    await page.keyboard.press("Escape");
  });

  test(`assigns and filters in a view by keyboard, on ${screen}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize(size);
    const title = `Menü ${member.workspace.name}`;
    const other = `Andere ${member.workspace.name}`;
    member.addTask(title);
    member.addTask(other);
    await member.signIn();
    await page.goto(member.project.path);
    const actions = page.getByRole("button", {
      name: `Aktionen für ${title}`,
    });
    await hydrated(actions);
    await actions.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Zuständig" }).focus();
    await page.keyboard.press("Enter");
    const search = page.getByRole("searchbox", {
      name: `Zuständig für ${title} durchsuchen`,
    });
    await expect(search).toBeFocused();
    await page.keyboard.type(colleague.name.slice(0, 4));
    await page.keyboard.press("Enter");
    await expect(search).toBeHidden();
    await expect(actions).toBeFocused();
    const main = page.getByRole("main");
    const assigned = main.locator(`[data-tip="Zuständig: ${colleague.name}"]`);
    await expect(assigned).toBeAttached();

    const filter = page.getByRole("button", { name: /^Filter\s*\d*$/ }).first();
    await filter.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Zuständig" }).focus();
    await page.keyboard.press("Enter");
    const byPerson = page.getByRole("searchbox", {
      name: "Filter: Zuständig durchsuchen",
    });
    await expect(byPerson).toBeFocused();
    await page.keyboard.type(colleague.name.slice(0, 4));
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitemcheckbox", { name: colleague.name }),
    ).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(main.getByRole("link", { name: other })).toHaveCount(0);
    await expect(main.getByRole("link", { name: title })).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Filter Zuständig: ${colleague.name} entfernen`,
      }),
    ).toBeVisible();
  });

  test(`fills a field of a base and filters by it by keyboard, on ${screen}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize(size);
    const [base, table, name, buyer, entry] = Array.from({ length: 5 }, () =>
      randomUUID(),
    );
    const at = `'${member.workspace.id}', '${base}'`;
    const role = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor')`;
    sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${member.workspace.id}', 'Lager ${member.workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${member.workspace.id}', 'base', '${member.userId}', ${role}),
  ('${base}', '${member.workspace.id}', 'base', '${colleague.userId}', ${role});
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', ${at}, 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${name}', ${at}, '${table}', 'Name', 'text', 1), ('${buyer}', ${at}, '${table}', 'Einkauf', 'person', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ('${entry}', ${at}, '${table}', '{"${name}": "Säge"}', 1),
  ('${randomUUID()}', ${at}, '${table}', '{"${name}": "Bohrer"}', 2);`);
    const path = `/workspaces/${member.workspace.id}/bases/${base}/tabellen/${table}`;
    await member.signIn();
    await page.goto(`${path}?eintrag=${entry}`);
    const value = page
      .getByRole("main")
      .getByRole("button", { name: /^Einkauf / });
    await hydrated(value);
    await value.focus();
    await page.keyboard.press("Enter");
    const person = page
      .getByRole("dialog", { name: "Einkauf von „Säge“" })
      .getByRole("combobox", { name: "Einkauf" });
    await expect(person).toBeFocused();
    // Typing opens the list, and Enter there waits for the first hit.
    await page.keyboard.type(colleague.name.slice(0, 4));
    await page.keyboard.press("Enter");
    await expect(person).toContainText(colleague.name);
    await expect(person).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(person).toBeHidden();
    await expect(value).toBeFocused();
    await expect(value).toContainText(colleague.name);
    await reload(page);
    await expect(value).toContainText(colleague.name);

    await page.goto(path);
    const entries = page.getByRole("main");
    const shown = (text: string) =>
      entries.getByText(text).filter({ visible: true }).first();
    await expect(shown("Bohrer")).toBeVisible();
    const filter = page.getByRole("button", { name: /^Filter\s*\d*$/ }).first();
    await hydrated(filter);
    await filter.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Einkauf" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("searchbox", { name: "Filter: Einkauf durchsuchen" }),
    ).toBeFocused();
    await page.keyboard.type(colleague.name.slice(0, 4));
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitemcheckbox", { name: colleague.name }),
    ).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(entries.getByText("Bohrer")).toHaveCount(0);
    await expect(shown("Säge")).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Filter Einkauf: ${colleague.name} entfernen`,
      }),
    ).toBeVisible();
  });
}

test("filters by somebody whose account is locked", async ({
  page,
  member,
  colleague,
}) => {
  const title = `Verwaist ${member.workspace.name}`;
  member.addTask(title);
  member.addTask(`Andere ${member.workspace.name}`);
  sql(`UPDATE app.task SET assignee_id = '${colleague.userId}' WHERE workspace_id = '${member.workspace.id}' AND title = '${title}';
UPDATE app.auth_user SET locked_at = now() WHERE id = '${colleague.userId}';`);
  await member.signIn();
  await page.goto(`${member.project.path}?zustaendig=${colleague.userId}`);
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: title })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Andere/ })).toHaveCount(0);

  // In the task the person stays readable, and nobody else gets a task of theirs.
  await main.getByRole("link", { name: title }).click();
  const person = page
    .getByRole("dialog", { name: "Aufgabe", exact: true })
    .locator('[data-tip="Zuständig ändern"]');
  await expect(person).toContainText(colleague.name);
  await hydrated(person);
  await person.click();
  const list = await listOf(person);
  await expect(personIn(list, colleague.name)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await list.getByRole("searchbox").fill(colleague.name);
  await expect(list.getByText("Nichts gefunden")).toBeVisible();
});
