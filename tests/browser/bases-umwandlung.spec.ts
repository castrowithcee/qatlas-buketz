import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

type Owner = { userId: string; workspace: { id: string; name: string } };

/** A base the account manages, with a table of entries with a name and the text of one more field. */
function addBase({ userId, workspace }: Owner, texts: string[]) {
  const [base, table, name, art] = [1, 2, 3, 4].map(() => randomUUID());
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}',
    (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${name}', ${place}, 'Name', 'text', 1), ('${art}', ${place}, 'Art', 'text', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${texts.map((text, at) => `('${randomUUID()}', ${place}, '${JSON.stringify({ [name!]: `Gerät ${at + 1}`, [art!]: text })}', ${at + 1})`).join(",")};`);
  const path = `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`;
  return { path, fields: `${path}/felder` };
}

/** Tabs to the element, as far as that is within reach, and presses the key on it. */
async function press(page: Page, name: string, key = "Enter") {
  const focused = () =>
    page.evaluate(() => {
      const at = document.activeElement as HTMLElement;
      return (
        at.getAttribute("aria-label") ??
        (at as HTMLSelectElement).labels?.[0]?.textContent ??
        at.textContent ??
        ""
      ).trim();
    });
  for (let step = 0; step < 40; step++) {
    if ((await focused()).startsWith(name)) return page.keyboard.press(key);
    await page.keyboard.press("Tab");
  }
  throw new Error(`Not reached with the keyboard: ${name}`);
}

/** Opens the window of the field "Art", with the keyboard alone. */
async function openWindow(page: Page, fields: string) {
  await page.goto(fields);
  const menu = page.getByRole("button", { name: "Aktionen für Feld Art" });
  await hydrated(menu);
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Bearbeiten" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  const window = page.getByRole("dialog", { name: "Feld Art" });
  await expect(window).toBeVisible();
  return window;
}

/** Chooses the type and waits for the preview. */
async function preview(page: Page, type: string) {
  await press(page, "Typ umwandeln");
  await page.keyboard.press("Tab");
  const select = page.getByRole("combobox", { name: "Neuer Typ" });
  await expect(select).toBeFocused();
  // Typing the name of an option chooses it in a closed select.
  await page.keyboard.type(type);
  await expect(select.locator("option:checked")).toHaveText(type);
  await press(page, "Vorschau ansehen");
  await expect(
    page.getByRole("heading", { name: `Vorschau: Umwandlung in ${type}` }),
  ).toBeFocused();
}

test("turns a text field into a choice with the keyboard alone", async ({
  page,
  member,
}) => {
  const base = addBase(member, ["Werkzeug", "Möbel", "Werkzeug"]);
  await member.signIn();
  const window = await openWindow(page, base.fields);
  await preview(page, "Einfachauswahl");
  await expect(window.getByText("Neue Optionen: 2")).toBeVisible();
  await press(page, "Umwandeln");
  await expect(
    window.getByText(/umgewandelt\.$|^Wird umgewandelt/),
  ).toBeVisible();

  await goTo(page, base.path);
  const value = (name: string) =>
    page
      .getByRole("table", { name: "Einträge" })
      .getByRole("button", { name, exact: true });
  await expect(async () => {
    await reload(page);
    await expect(value("Möbel")).toHaveCount(1, { timeout: 2000 });
    await expect(value("Werkzeug")).toHaveCount(2, { timeout: 2000 });
  }).toPass();
});

test("asks to confirm values that would be lost", async ({ page, member }) => {
  const base = addBase(member, ["12", "viele"]);
  await member.signIn();
  const window = await openWindow(page, base.fields);
  await preview(page, "Zahl");
  await expect(window.getByText("Gerät 2")).toBeVisible();
  const convert = window.getByRole("button", { name: "Umwandeln" });
  await expect(convert).toHaveAttribute("aria-disabled", "true");
  await press(page, "Ja, 1 Wert geht verloren", "Space");
  await press(page, "Umwandeln");
  await expect(
    window.getByText(/umgewandelt\.$|^Wird umgewandelt/),
  ).toBeVisible();
  await expect(window.getByText("Typ: Zahl")).toBeVisible();
});
