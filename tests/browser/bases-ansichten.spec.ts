import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { psql } from "../integration/stack";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";
import { chooseOption, typeOption } from "./choose-option";

type Owner = { userId: string; workspace: { id: string; name: string } };

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

/** A base with one table of wines, whose fields are the name, "Bestand" and "Art". */
function addWines({ userId, workspace }: Owner, key = "project_editor") {
  const [base, table] = [randomUUID(), randomUUID()];
  const field = { name: randomUUID(), stock: randomUUID(), kind: randomUUID() };
  const option = { red: randomUUID(), white: randomUUID() };
  const place = `'${workspace.id}', '${base}', '${table}'`;
  const addMember = (user: string, as: string) =>
    sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${user}', ${role(as)});`);
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment ${workspace.name}');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${field.name}', ${place}, 'Name', 'text', 1, NULL),
  ('${field.stock}', ${place}, 'Bestand', 'number', 2, 'plain'),
  ('${field.kind}', ${place}, 'Art', 'single_select', 3, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES
  ('${option.red}', ${place}, '${field.kind}', 'Rot', 'red', 1),
  ('${option.white}', ${place}, '${field.kind}', 'Weiß', 'yellow', 2);`);
  addMember(userId, key);
  return {
    path: `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
    field,
    addMember,
    /** Entries in their order, and their ids. */
    add(...wines: [name: string, stock: number, kind: keyof typeof option][]) {
      const ids = wines.map(() => randomUUID());
      sql(`INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${wines.map(([name, stock, kind], n) => `('${ids[n]}', ${place}, '${JSON.stringify({ [field.name]: name, [field.stock]: stock, [field.kind]: option[kind] })}', ${n + 1})`).join(",")};`);
      return ids;
    },
    addMany(count: number) {
      sql(`INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT ${place}, jsonb_build_object('${field.name}', 'Wein ' || n, '${field.stock}', n), n FROM generate_series(1, ${count}) n;`);
    },
    addView(name: string, options: object) {
      sql(`INSERT INTO app.base_view (workspace_id, base_id, table_id, created_by, name, presentation, options, position)
  VALUES (${place}, '${userId}', '${name}', 'table', '${JSON.stringify(options)}', 1);`);
    },
    /** What the server holds. */
    count: (condition: string) =>
      Number(
        psql(
          "postgres",
          `SELECT count(*) FROM app.base_entry WHERE table_id = '${table}' AND ${condition}`,
        ),
      ),
    fields: () =>
      psql(
        "postgres",
        `SELECT string_agg(name, ',' ORDER BY position, id) FROM app.base_field WHERE table_id = '${table}'`,
      ),
  };
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const cell = (page: Page, entry: string, field: string) =>
  page.locator(`[data-cell="${entry}:${field}"]`);
const wine = (page: Page, name: string) =>
  page.getByRole("rowheader").filter({ hasText: name });
/** The menu that is open. */
const menu = (page: Page) => page.locator("[popover]:popover-open");
const item = (page: Page, name: string) =>
  menu(page)
    .locator("[role^=menuitem]")
    .filter({ hasText: new RegExp(`^${name}$`) });

async function openHeading(page: Page, column: string) {
  const heading = page
    .getByRole("columnheader", { name: column, exact: true })
    .getByRole("button");
  await hydrated(heading);
  await heading.click();
}
async function nameView(page: Page, name: string) {
  const input = page.getByRole("textbox", { name: "Name der Ansicht" });
  await expect(input).toBeFocused();
  await input.fill(name);
  await input.press("Enter");
  await expect(input).toBeHidden();
}
const view = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Ansichten" })
    .getByRole("link", { name: new RegExp(`^${name}`) });
/** As a browser does it, to what has the focus. Answers whether the page took it. */
const paste = (page: Page, text: string) =>
  page.evaluate((value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    const init = { clipboardData, bubbles: true, cancelable: true };
    const event = new ClipboardEvent("paste", init);
    return !document.activeElement!.dispatchEvent(event);
  }, text);

test("shares a view with „oder“, sorting and groups, and keeps a personal one", async ({
  page,
  member,
  colleague,
}) => {
  const base = addWines(member);
  base.add(["Knapp", 3, "white"], ["Rotwein", 9, "red"], ["Voll", 9, "white"]);
  base.addMember(
    psql(
      "postgres",
      `SELECT id FROM app.auth_user WHERE name = '${colleague.name}'`,
    ),
    "project_editor",
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);

  await openHeading(page, "Bestand");
  await item(page, "Danach filtern").click();
  await item(page, "bis").click();
  const value = menu(page).getByLabel("Bestand: eigener Wert");
  await value.fill("5");
  await value.press("Enter");
  await expect(wine(page, "Voll")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openHeading(page, "Art");
  await item(page, "Danach filtern").click();
  await item(page, "Rot").click();
  await expect(page.getByText("Kein Eintrag passt zum Filter")).toBeVisible();
  // The heading and its menu stay, for another value.
  await expect(item(page, "Rot")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await button(page, "und").click();
  await expect(wine(page, "Rotwein")).toBeVisible();
  await expect(wine(page, "Knapp")).toBeVisible();
  await openHeading(page, "Bestand");
  await item(page, "Absteigend sortieren").click();
  await expect(
    page.getByRole("columnheader", { name: "Bestand", exact: true }),
  ).toHaveAttribute("aria-sort", "descending");
  await openHeading(page, "Art");
  await item(page, "Danach gruppieren").click();
  await expect(button(page, /^Rot\s*1$/)).toBeVisible();

  await button(page, "Als neue Ansicht speichern").click();
  await nameView(page, "Engpass");
  await expect(view(page, "Engpass")).toHaveAttribute("aria-current", "page");
  await button(page, "Ansicht „Engpass“ bearbeiten").click();
  const views = page.getByRole("navigation", { name: "Ansichten" });
  const shownWithMessage = views.evaluate(
    (bar) =>
      new Promise<string>((done) => {
        const observer = new MutationObserver(() => {
          if (!/ist für die Base geteilt/.test(document.body.textContent!))
            return;
          observer.disconnect();
          done(bar.textContent!);
        });
        observer.observe(document.body, { subtree: true, childList: true });
      }),
  );
  await item(page, "Für die Base teilen").click();
  await expect(page.getByText(/ist für die Base geteilt/)).toBeVisible();
  // A sign of the view goes as it is shared. Later than the message it would move the buttons.
  expect(await shownWithMessage).toContain("geteilt in der Base");
  await button(page, "Neue Ansicht").click();
  await item(page, "Tabelle").click();
  await nameView(page, "Nur meine");
  await expect(view(page, "Nur meine")).toHaveAttribute("aria-current", "page");

  await colleague.signIn();
  const other = await openBeside(page, base.path);
  await expect(wine(other, "Voll")).toBeVisible();
  await expect(view(other, "Nur meine")).toHaveCount(0);
  await view(other, "Engpass").click();
  await expect(button(other, /^Rot\s*1$/)).toBeVisible();
  await expect(button(other, "oder")).toBeVisible();
  await expect(wine(other, "Voll")).toHaveCount(0);
  await expect(wine(other, "Knapp")).toBeVisible();
});

test("keeps the views in their place while the page comes to life", async ({
  page,
  member,
}) => {
  const base = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route("**/*.js*", async (route) => {
    await released;
    await route.continue();
  });
  // Another font would move the views as well.
  await page.route("**/*.woff2", (route) => route.abort());
  await page.goto(base.path, { waitUntil: "commit" });
  const all = view(page, "Alle Einträge");
  await expect(all).toBeVisible();
  // The browser tells its place even before the styles are there. The scripts still wait.
  await expect
    .poll(() =>
      page
        .locator("link[rel=stylesheet]")
        .evaluateAll(
          (links) =>
            links.length > 0 &&
            links.every((link) => (link as HTMLLinkElement).sheet),
        ),
    )
    .toBe(true);
  const before = await all.boundingBox();
  expect(
    await all.evaluate((link) =>
      Object.keys(link).some((key) => key.startsWith("__reactProps")),
    ),
  ).toBe(false);
  release();
  await hydrated(button(page, "Weine"));
  await hydrated(button(page, "Aktionen für Tabelle Weine"));
  expect(await all.boundingBox()).toEqual(before);
});

test("opens a view whose field is gone and says so", async ({
  page,
  member,
}) => {
  const base = addWines(member);
  base.add(["Knapp", 3, "white"], ["Voll", 9, "white"]);
  const gone = randomUUID();
  base.addView("Mit Lücke", {
    filter: {
      match: "all",
      conditions: [
        { fieldId: gone, comparison: "eq", values: ["x"] },
        { fieldId: base.field.stock, comparison: "lte", values: [5] },
      ],
    },
    sort: [{ fieldId: gone, descending: false }],
    group: { fieldId: gone },
    fields: [gone, base.field.stock],
    widths: {},
    summaries: { [gone]: "count" },
  });
  await member.signIn();
  await page.goto(base.path);
  await expect(wine(page, "Voll")).toBeVisible();
  await view(page, "Mit Lücke").click();
  await expect(page.getByText(/^Beim Öffnen übergangen/)).toBeVisible();
  await expect(wine(page, "Voll")).toHaveCount(0);
  await expect(wine(page, "Knapp")).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Bestand", exact: true }),
  ).toBeVisible();
});

test("pastes 200 rows and names the two values that do not fit", async ({
  page,
  member,
}) => {
  const base = addWines(member);
  const [first] = base.add(["Alt", 1, "white"]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);
  const start = cell(page, first!, base.field.name);
  await hydrated(start);
  await start.focus();
  const rows = Array.from({ length: 200 }, (_, n) => [
    `Wein ${n + 1}`,
    n === 9 ? "viele" : `1.${String(n).padStart(3, "0")},5`,
    n === 19 ? "Blau" : "Rot",
  ]);
  await paste(page, `${rows.map((row) => row.join("\t")).join("\r\n")}\r\n`);

  const said = page.getByRole("region", { name: "Ergebnis" });
  await expect(said).toContainText(
    "1 Eintrag geändert, 199 Einträge angelegt. Nicht übernommen: 2.",
  );
  // Below the pointer the message waits for the checks.
  await button(page, "Rückgängig").first().hover();
  await expect(said.getByRole("listitem")).toHaveText([
    "Zeile 10, Bestand: „viele“. Das ist keine Zahl.",
    "Zeile 20, Art: „Blau“. Diese Option gibt es nicht.",
  ]);
  await expect(page.getByText("200 Einträge", { exact: true })).toBeVisible();
  await expect(start).toHaveText("Wein 1");
  await expect(start).toBeFocused();
  // Everything else of these two rows was taken.
  expect(base.count(`doc ->> '${base.field.name}' LIKE 'Wein %'`)).toBe(200);
  expect(base.count(`NOT doc ? '${base.field.stock}'`)).toBe(1);
  expect(base.count(`NOT doc ? '${base.field.kind}'`)).toBe(1);
  expect(base.count(`(doc ->> '${base.field.stock}')::numeric = 1199.5`)).toBe(
    1,
  );
  await button(page, "Ergebnis schließen").click();
  await expect(said).toHaveCount(0);

  await button(page, "Rückgängig").first().click();
  await expect(start).toHaveText("Alt");
});

test("fills an empty table from a spreadsheet", async ({ page, member }) => {
  const base = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);
  // The table listens a moment after React has taken over its elements.
  const rows = "Barbera\t3\tRot\r\nRiesling\t4\tWeiß\r\n";
  await expect.poll(() => paste(page, rows)).toBe(true);
  await expect(wine(page, "Barbera")).toBeVisible();
  await expect(wine(page, "Riesling")).toBeVisible();
  expect(base.count(`doc ? '${base.field.kind}'`)).toBe(2);
});

test("chooses, changes, marks and empties by keyboard alone", async ({
  page,
  member,
}) => {
  const base = addWines(member);
  const ids = base.add(
    ["A", 1, "red"],
    ["B", 2, "red"],
    ["C", 3, "red"],
    ["D", 4, "red"],
  );
  const stock = (n: number) => cell(page, ids[n]!, base.field.stock);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);
  const first = cell(page, ids[0]!, base.field.name);
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("ArrowLeft");
  const sign = page.getByRole("checkbox", { name: "„A“ auswählen" });
  await expect(sign).toBeFocused();
  await page.keyboard.press("Space");
  await expect(sign).toBeChecked();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  const bar = page.getByRole("group", { name: "Auswahl" });
  await expect(bar).toContainText("3 ausgewählt");
  await page.keyboard.press("Enter");
  await expect(button(page, "Ändern")).toBeFocused();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "In 3 Einträgen ändern" });
  const field = sheet.getByRole("combobox");
  await expect(field).toBeFocused();
  await typeOption(field, "Bestand");
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("spinbutton")).toBeFocused();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  for (const n of [0, 1, 2]) await expect(stock(n)).toHaveText("7");
  await expect(stock(3)).toHaveText("4");
  await expect(button(page, "Ändern")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);

  await expect(cell(page, ids[2]!, base.field.name)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator("[data-at][aria-selected=true]")).toHaveCount(4);
  await page.keyboard.press("Delete");
  await expect(stock(2)).toContainText("Ohne Wert");
  await expect(cell(page, ids[3]!, base.field.kind)).toContainText("Ohne Wert");
  await expect(stock(1)).toHaveText("7");
  await button(page, "Rückgängig").first().focus();
  await page.keyboard.press("Enter");
  await expect(stock(2)).toHaveText("7");
  await expect(cell(page, ids[3]!, base.field.kind)).toHaveText("Rot");
});

test("chooses entries and adds a field on a phone", async ({
  page,
  member,
}) => {
  const base = addWines(member, "project_manager");
  base.add(
    ["Barbera", 1, "red"],
    ["Riesling", 2, "white"],
    ["Merlot", 3, "red"],
  );
  await page.setViewportSize({ width: 375, height: 760 });
  await member.signIn();
  await page.goto(base.path);
  const expectNoOverflow = async () =>
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  const actions = button(page, "Aktionen für Barbera");
  await hydrated(actions);
  await actions.click();
  await item(page, "Auswählen").click();
  const bar = page.getByRole("group", { name: "Auswahl" });
  await expect(bar).toContainText("1 ausgewählt");
  await page.getByRole("checkbox", { name: "„Merlot“ auswählen" }).click();
  await expect(bar).toContainText("2 ausgewählt");
  await expectNoOverflow();
  await button(page, "Ändern").click();
  const sheet = page.getByRole("dialog", { name: "In 2 Einträgen ändern" });
  await chooseOption(sheet.getByRole("combobox"), "Bestand");
  await sheet.getByRole("spinbutton").fill("8");
  await expectNoOverflow();
  await sheet.getByRole("button", { name: "Wert setzen" }).click();
  await expect(sheet).toBeHidden();
  await expect(wine(page, "Barbera")).toContainText("8, Rot");
  await expect(wine(page, "Merlot")).toContainText("8, Rot");
  await expect(wine(page, "Riesling")).toContainText("2, Weiß");
  await button(page, "Auswahl aufheben").click();
  await expect(bar).toHaveCount(0);

  await button(page, "Anzeige").click();
  await item(page, "Felder ordnen").click();
  await item(page, "Art").click();
  await item(page, "Feld links einfügen").click();
  const form = page.getByRole("dialog", { name: "Feld anlegen" });
  await form.getByLabel("Name", { exact: true }).fill("Jahrgang");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(form).toBeHidden();
  expect(base.fields()).toBe("Name,Bestand,Jahrgang,Art");
  await expectNoOverflow();
});

test("jumps to the end of thousands of entries and holds only those in sight", async ({
  page,
  member,
}) => {
  const base = addWines(member);
  base.addMany(5000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);
  const first = wine(page, "Wein 1").first().locator("[data-cell]:not(input)");
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("Control+End");
  const last = page.locator('[data-line="4999"]');
  await expect(last).toContainText("Wein 5000");
  await expect(last).toBeInViewport();
  expect(await page.locator("[data-line]").count()).toBeLessThanOrEqual(100);
  await page.keyboard.press("Control+Home");
  await expect(page.locator('[data-line="0"]')).toContainText("Wein 1");
  expect(await page.locator("[data-line]").count()).toBeLessThanOrEqual(100);
});
