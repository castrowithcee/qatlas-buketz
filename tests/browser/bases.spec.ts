import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";
import { chooseOption } from "./choose-option";
import { saveMark } from "./save-mark";

type Owner = { userId: string; workspace: { id: string; name: string } };
type Type = "text" | "number";

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

/** A base the account may edit, with one table. Its fields are the name and those given. */
function addBase({ userId, workspace }: Owner, others: [string, Type][]) {
  const base = randomUUID();
  const table = randomUUID();
  const name = `Lager ${workspace.name}`;
  const fields = [["Name", "text"] as const, ...others].map(
    ([name, type], index) => ({ id: randomUUID(), name, type, index }),
  );
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', '${name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', ${role("project_editor")});
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ${fields.map(({ id, name, type, index }) => `('${id}', ${place}, '${name}', '${type}', ${index + 1}, ${type === "number" ? "'plain'" : "NULL"})`).join(",")};`);
  const api = `/api/v1/bases/${base}/tables/${table}/entries`;
  return {
    name,
    path: `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
    field: (name: string) => fields.find((one) => one.name === name)!.id,
    addEntry(values: Record<string, string | number>, at = 1) {
      const id = randomUUID();
      const doc = Object.entries(values).map(([name, value]) => [
        fields.find((one) => one.name === name)!.id,
        value,
      ]);
      sql(
        `INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES ('${id}', ${place}, '${JSON.stringify(Object.fromEntries(doc))}', ${at});`,
      );
      return id;
    },
    /** As an agent would, through the API. */
    async change(page: Page, entry: string, values: Record<string, unknown>) {
      const response = await page.request.patch(`${api}/${entry}`, {
        headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
        data: { version: 1, values },
      });
      expect(response.status(), await response.text()).toBe(200);
    },
    setRole(key: string) {
      sql(
        `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${base}' AND user_id = '${userId}';`,
      );
    },
    lose() {
      sql(
        `DELETE FROM app.place_member WHERE place_id = '${base}' AND user_id = '${userId}';`,
      );
    },
  };
}

const PHONE = { width: 375, height: 760 };
const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true });
/** The input of one value, which lies above everything else. */
const editorOf = (page: Page, field: string) =>
  page.getByRole("dialog", { name: new RegExp(`^${field} von `) });
const cell = (page: Page, entry: string, field: string) =>
  page.getByRole("table").locator(`[data-cell="${entry}:${field}"]`);

/** The page itself is never wider than the window. */
async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test("builds an inventory alone on a phone", async ({ page, member }) => {
  const name = `Inventar ${member.workspace.name}`;
  const main = page.getByRole("main");
  await member.signIn();
  await page.setViewportSize(PHONE);
  await page.goto(`/workspaces/${member.workspace.id}/bases`);

  const start = main.getByRole("link", { name: "Erste Base anlegen" });
  await hydrated(start);
  await start.click();
  await main.getByLabel("Name", { exact: true }).fill(name);
  const createBase = button(main, "Base anlegen");
  await hydrated(createBase);
  await createBase.click();
  const tableName = main.getByLabel("Name der neuen Tabelle");
  await tableName.fill("Geräte");
  await hydrated(button(main, "Tabelle anlegen"));
  await button(main, "Tabelle anlegen").click();
  await expect(main.getByText("Noch keine Einträge")).toBeVisible();
  await expectNoOverflow(page);
  const path = new URL(page.url()).pathname;

  // A phone has no room for the link beside the views.
  const switcher = button(main, "Geräte");
  await hydrated(switcher);
  await switcher.click();
  await page.getByRole("menuitem", { name: "Felder", exact: true }).click();
  const list = main.getByRole("list", { name: "Felder" });
  const sheet = page.getByRole("dialog", { name: "Feld anlegen" });
  for (const [field, type, line] of [
    ["Ort", "Text", "OrtText"],
    ["Preis", "Zahl", "PreisBetrag"],
    ["Art", "Einfachauswahl", "ArtEinfachauswahl"],
  ] as const) {
    await hydrated(button(main, "Feld"));
    await button(main, "Feld").click();
    await sheet.getByLabel("Name", { exact: true }).fill(field);
    // The options count as text of the label.
    await chooseOption(sheet.getByLabel(/^Typ/), type);
    if (field === "Preis") {
      await chooseOption(sheet.getByLabel("Zahlenformat"), "Betrag");
    }
    await expectNoOverflow(page);
    await button(sheet, "Anlegen").click();
    await expect(sheet).toBeHidden();
    await expect(
      list.getByRole("listitem").filter({ hasText: line }),
    ).toBeVisible();
  }
  const kinds = page.getByRole("dialog", { name: "Feld Art" });
  for (const option of ["Werkzeug", "Möbel"]) {
    await kinds.getByLabel("Werte", { exact: true }).fill(option);
    await page.keyboard.press("Enter");
    await expect(
      kinds.getByRole("textbox", { name: `Name von ${option}` }),
    ).toHaveValue(option);
  }
  await button(kinds, "Schließen").click();
  await expect(kinds).toBeHidden();

  await main.getByRole("link", { name: "Einträge", exact: true }).click();
  const items = [
    ["Bohrer", "Halle 3", "12.5", "Werkzeug", "Halle 3, 12,50 €, Werkzeug"],
    ["Regal", "Keller", "80", "Möbel", "Keller, 80,00 €, Möbel"],
  ] as const;
  for (const [item, place, price, kind, line] of items) {
    const add = main.locator('[data-tip="Eintrag anlegen"]');
    await hydrated(add);
    await add.click();
    const field = main.getByRole("textbox", { name: "Name", exact: true });
    await expect(field).toBeFocused();
    await field.fill(item);
    await button(main, "Anlegen").click();
    const entry = page.getByRole("dialog", { name: item, exact: true });
    await expect(entry).toBeVisible();
    for (const [name, value, text] of [
      ["Ort", place, place],
      ["Preis", price, line.split(", ")[1]!],
    ] as const) {
      const shown = button(entry, new RegExp(`^${name} `));
      await shown.click();
      const editor = editorOf(page, name);
      await editor.getByLabel(name, { exact: true }).fill(value);
      // Not by its label, which has the text of a textarea in it from here on.
      const input = editor.locator("input, textarea");
      // Each step on its own, so that a lost value names the step that lost it.
      await expect(input).toHaveValue(value);
      await expectNoOverflow(page);
      await expect(input).toHaveValue(value);
      await button(editor, "Speichern").click();
      await expect(editor).toBeHidden();
      await expect(shown).toContainText(text.replaceAll(" €", "\u00a0€"));
    }
    await button(entry, /^Art /).click();
    const editor = editorOf(page, "Art");
    await chooseOption(editor.getByLabel(/^Art/), kind);
    // A choice is saved without a button.
    await expect(editor).toBeHidden();
    await expect(button(entry, /^Art /)).toContainText(kind);
    await button(entry, "Schließen").click();
    await expect(entry).toBeHidden();
  }

  // What the server holds, not only what the page shows.
  const again = await openBeside(page, path);
  await again.setViewportSize(PHONE);
  for (const [item, , , , line] of items) {
    await expect(
      again.getByRole("rowheader").filter({ hasText: item }),
    ).toContainText(line.replaceAll(" €", "\u00a0€"));
  }
  await expectNoOverflow(again);
});

test("shows a change of an agent at once and leaves an open input alone", async ({
  page,
  member,
}) => {
  const base = addBase(member, [
    ["Ort", "text"],
    ["Bestand", "number"],
  ]);
  const near = base.addEntry({ Name: "Bohrer", Ort: "Halle", Bestand: 1 });
  const far = Array.from({ length: 55 }, (_, n) =>
    base.addEntry({ Name: `Teil ${n}`, Bestand: 0 }, n + 2),
  ).at(-1)!;
  const [place, stock] = [base.field("Ort"), base.field("Bestand")];
  await member.signIn();
  await page.goto(base.path);

  const first = cell(page, near, base.field("Name"));
  await hydrated(first);
  await expect(cell(page, far, stock)).toHaveCount(0);
  await first.focus();
  await page.keyboard.press("Control+End");
  await expect(cell(page, far, stock)).toHaveText("0");
  await expect(cell(page, far, stock)).toBeFocused();
  await page.keyboard.press("Control+Home");
  await expect(first).toBeFocused();

  await cell(page, near, place).click();
  const input = editorOf(page, "Ort").getByRole("textbox");
  await expect(input).toBeFocused();
  await input.fill("Keller");
  await base.change(page, near, { [stock]: 9 });
  await base.change(page, far, { [stock]: 7 });
  await expect(cell(page, near, stock)).toHaveText("9");
  // Its row scrolls away, and the other one comes into sight as it is now.
  await page
    .getByRole("table")
    .evaluate((table) => table.parentElement!.scrollTo(0, 100_000));
  await expect(cell(page, far, stock)).toHaveText("7");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Keller");
  // Another value of the same entry is no conflict.
  await page.keyboard.press("Enter");
  await expect(input).toBeHidden();
  await expect(cell(page, near, place)).toContainText("Keller");

  const again = await openBeside(page, base.path);
  await expect(cell(again, near, place)).toHaveText("Keller");
  await expect(cell(again, near, stock)).toHaveText("9");
});

test("takes the inputs away with the right to edit, and everything with that to see", async ({
  page,
  member,
}) => {
  const base = addBase(member, [["Ort", "text"]]);
  const entry = base.addEntry({ Name: "Geheimgerät", Ort: "Halle" });
  const place = base.field("Ort");
  await member.signIn();
  await page.goto(base.path);
  const main = page.getByRole("main");
  await hydrated(cell(page, entry, place));
  await cell(page, entry, place).click();
  await editorOf(page, "Ort").getByRole("textbox").fill("Mein Vorschlag");

  base.setRole("project_viewer");
  await expect(main.getByText(/nicht mehr ändern/)).toBeVisible();
  await expect(editorOf(page, "Ort")).toHaveCount(0);
  const kept = main.getByRole("textbox", { name: "Ort", exact: true });
  await expect(kept).toHaveValue("Mein Vorschlag");
  await expect(kept).not.toBeEditable();
  await expect(cell(page, entry, place)).toHaveText("Halle");
  await expect(page.locator('[data-tip="Eintrag anlegen"]')).toHaveCount(0);
  await expect(page.locator('[data-tip="Ort ändern"]')).toHaveCount(0);

  base.lose();
  // The page behind the address, after everything was loaded anew.
  await expect(
    main.getByRole("heading", { name: "Nicht mehr verfügbar" }),
  ).toBeVisible();
  await expect(main.getByRole("textbox")).toHaveValue("Mein Vorschlag");
  const content = await page.content();
  for (const text of ["Geheimgerät", "Halle", base.name]) {
    expect(content).not.toContain(text);
  }
});

test("keeps 40 fields within a phone and saves in the sheet", async ({
  page,
  member,
}) => {
  const others = Array.from(
    { length: 39 },
    (_, n) => [`Feld ${n + 1}`, "text"] as [string, Type],
  );
  const base = addBase(member, others);
  base.addEntry(
    Object.fromEntries([
      ["Name", "Vielfeld"],
      ...others.map(([name]) => [name, `Wert von ${name}`]),
    ]),
  );
  await member.signIn();
  await page.setViewportSize(PHONE);
  await page.goto(base.path);
  const line = button(page.getByRole("rowheader"), /^Vielfeld/);
  await hydrated(line);
  await expect(line).toContainText("Wert von Feld 4");
  await expect(line).not.toContainText("Wert von Feld 5");
  await expectNoOverflow(page);

  await line.click();
  const sheet = page.getByRole("dialog", { name: "Vielfeld", exact: true });
  const last = button(sheet, /^Feld 39 /);
  // The name is the heading above them.
  const fields = sheet.getByRole("list", { name: "Felder" });
  await expect(fields.getByRole("listitem")).toHaveCount(39);
  await last.click();
  const editor = editorOf(page, "Feld 39");
  await editor.getByRole("textbox").fill("Ganz unten");
  await expectNoOverflow(page);
  // Leaving the input saves it.
  await sheet.getByRole("heading", { name: "Beschreibung" }).click();
  await expect(editor).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(last).toContainText("Ganz unten");
  await expect(saveMark(last)).toBeAttached();
  await button(sheet, "Schließen").click();
  await expect(sheet).toBeHidden();
  await expectNoOverflow(page);

  const again = await openBeside(page, base.path);
  await expect(again.getByText("Ganz unten")).toBeVisible();
});

test("adds and changes entries by keyboard alone", async ({ page, member }) => {
  const base = addBase(member, [
    ["Ort", "text"],
    ["Bestand", "number"],
  ]);
  const entry = base.addEntry({ Name: "Bohrer", Ort: "Halle", Bestand: 1 });
  const [place, stock] = [base.field("Ort"), base.field("Bestand")];
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);
  const first = cell(page, entry, base.field("Name"));
  await hydrated(first);

  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, entry, place)).toBeFocused();
  await page.keyboard.press("Enter");
  const input = editorOf(page, "Ort").getByRole("textbox");
  await expect(input).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Verworfen");
  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expect(cell(page, entry, place)).toBeFocused();
  await expect(cell(page, entry, place)).toHaveText("Halle");

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  const number = editorOf(page, "Bestand").getByRole("spinbutton");
  await expect(number).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("25");
  await page.keyboard.press("Enter");
  await expect(number).toBeHidden();
  await expect(cell(page, entry, stock)).toBeFocused();
  await expect(cell(page, entry, stock)).toContainText("25");

  const add = page.locator('[data-tip="Eintrag anlegen"]');
  await add.focus();
  await page.keyboard.press("Enter");
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toBeFocused();
  await page.keyboard.type("Säge");
  await page.keyboard.press("Enter");
  await expect(name).toBeHidden();
  await expect(
    page.locator("[data-cell]:focus").filter({ hasText: "Säge" }),
  ).toHaveCount(1);
  // Its sheet is only for an entry that is out of sight.
  await expect(page.getByRole("dialog")).toBeHidden();

  const again = await openBeside(page, base.path);
  await expect(cell(again, entry, stock)).toHaveText("25");
  await expect(cell(again, entry, place)).toHaveText("Halle");
  await expect(again.getByRole("rowheader", { name: /Säge/ })).toBeVisible();
});

test("opens a base from its row, and the menu of the row", async ({
  page,
  member,
}) => {
  const base = addBase(member, []);
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/bases`);
  const row = page
    .getByRole("table", { name: "Bases" })
    .getByRole("row")
    .filter({ hasText: base.name });
  const menu = row.getByRole("button", { name: /^Aktionen für/ });
  await hydrated(menu);
  await row.hover();
  await menu.click();
  await expect(
    page.getByRole("menuitem", { name: "Link kopieren" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "Link kopieren" }),
  ).toBeHidden();
  await expect(menu).toBeFocused();
  await row.getByRole("link", { name: base.name }).click();
  await expect(page).toHaveURL(new RegExp(`${base.path}$`));
});

test("keeps what is typed while the page is drawn anew", async ({
  page,
  member,
}) => {
  // An answer can be handled right after the first listener of an input. It then puts the former value back.
  await page.addInitScript(() => {
    const listen = window.addEventListener.bind(window);
    let isFirst = true;
    Object.assign(window, { drawn: 0 });
    window.addEventListener = ((...all: Parameters<typeof listen>) => {
      listen(...all);
      if (all[0] !== "input" || !isFirst) return;
      isFirst = false;
      listen(
        "input",
        ({ target }) => {
          (window as unknown as { drawn: number }).drawn += 1;
          (target as HTMLInputElement).value = "1";
        },
        true,
      );
    }) as typeof listen;
  });
  const base = addBase(member, [["Bestand", "number"]]);
  const stock = base.field("Bestand");
  const entry = base.addEntry({ Name: "Bohrer", Bestand: 1 });
  await member.signIn();
  await page.goto(base.path);
  const shown = cell(page, entry, stock);
  await hydrated(shown);
  await shown.click();
  const input = editorOf(page, "Bestand").getByRole("spinbutton");
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+a");
  await page.keyboard.type("12.5");
  await expect(input).toHaveValue("12.5");
  expect(
    await page.evaluate(() => (window as unknown as { drawn: number }).drawn),
  ).toBeGreaterThan(3);
  await page.keyboard.press("Enter");
  await expect(input).toBeHidden();
  await expect(shown).toContainText("12,5");
});
