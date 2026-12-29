import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import {
  expect,
  goTo,
  hydrated,
  openBeside,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";
import { chooseOption } from "./choose-option";

/**
 * A base with twelve wines, "Wein 1" at a price of 1 and so on. The even ones are red, the others white; the first
 * six came in January, the others in April.
 */
function addWines({ userId, workspace }: Member) {
  const [base, table, name, price, kind, day, red, white] = Array.from(
    { length: 8 },
    () => randomUUID(),
  ) as [string, ...string[]];
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${name}', ${place}, 'Name', 'text', 1, NULL),
  ('${price}', ${place}, 'Preis', 'number', 2, 'plain'),
  ('${kind}', ${place}, 'Art', 'single_select', 3, NULL),
  ('${day}', ${place}, 'Eingang', 'date', 4, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES
  ('${red}', ${place}, '${kind}', 'Rot', 'red', 1), ('${white}', ${place}, '${kind}', 'Weiß', 'yellow', 2);
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT ${place}, jsonb_build_object('${name}', 'Wein ' || n, '${price}', n,
           '${kind}', CASE WHEN n % 2 = 0 THEN '${red}' ELSE '${white}' END,
           '${day}', CASE WHEN n <= 6 THEN '2026-01-15' ELSE '2026-04-15' END), n
    FROM generate_series(1, 12) n;`);
  const path = `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`;
  const chart = `${path}?darstellung=diagramm&wert=${price}:summe`;
  return {
    base,
    table,
    kind,
    path,
    byKind: `${chart}&gruppe=${kind}`,
    byMonth: `${chart}&gruppe=${day}:monat`,
    byName: `${chart}&gruppe=${name}`,
    second: `&zweite-gruppe=${kind}`,
  };
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const item = (page: Page, name: string) =>
  page
    .locator("[popover]:popover-open [role^=menuitem]")
    .filter({ hasText: new RegExp(`^${name}$`) });
const select = (page: Page, name: string) =>
  page.getByRole("combobox", { name, exact: true });
const chooseKind = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Art des Diagramms" })
    .locator("label")
    .filter({ hasText: name })
    .click();
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
const close = (page: Page, name: string) =>
  dialog(page, name)
    .getByRole("button", { name: "Schließen", exact: true })
    .click();
const entries = (page: Page, part: string) =>
  dialog(page, part)
    .getByRole("list", { name: "Einträge" })
    .getByRole("listitem");
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("saves a chart and shows the entries behind its parts", async ({
  page,
  member,
}) => {
  const wines = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(wines.path);
  const add = button(page, "Neue Ansicht");
  await hydrated(add);
  await add.click();
  await item(page, "Diagramm").click();
  const name = page.getByRole("textbox", { name: "Name der Ansicht" });
  await expect(name).toBeFocused();
  await name.fill("Wert je Art");
  await name.press("Enter");
  await expect(name).toBeHidden();
  // Without a choice it counts, by the first field with few values.
  await expect(button(page, /^Rot: 6, Einträge zeigen/)).toBeVisible();

  await chooseKind(page, "Balken");
  await chooseOption(select(page, "Zusammenfassung"), "Summe");
  await expect(
    page.getByRole("heading", { name: "Preis je Art" }),
  ).toBeVisible();
  // With it come the views as they are after the renaming.
  await expect(page).toHaveURL(/[?&]wert=/);
  await button(page, "Speichern").click();
  await expect(
    page.getByText("Ansicht „Wert je Art“ gespeichert."),
  ).toBeVisible();
  await reload(page);
  await expect(button(page, "Speichern")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Balken" })).toBeChecked();

  const red = button(page, /^Rot: 42, 6 Einträge/);
  await hydrated(red);
  await red.click();
  await expect(dialog(page, "Rot")).toContainText("Preis: 42, 6 Einträge");
  await expect(entries(page, "Rot")).toHaveCount(6);
  await dialog(page, "Rot")
    .getByRole("button", { name: /^Wein 4\b/ })
    .click();
  await expect(dialog(page, "Wein 4")).toBeVisible();
  await expect(dialog(page, "Rot")).toHaveCount(0);
  await dialog(page, "Wein 4")
    .getByRole("button", { name: "Nächster Eintrag" })
    .click();
  // The next one of the part, not of the table.
  await expect(dialog(page, "Wein 6")).toBeVisible();
  await close(page, "Wein 6");
  await expect(entries(page, "Rot")).toHaveCount(6);
  await close(page, "Rot");
  await expect(red).toBeFocused();

  const values = page.getByText("Werte als Tabelle");
  await values.click();
  await expect(page.getByRole("row")).toHaveText([
    "ArtPreisEinträge",
    "Rot426",
    "Weiß366",
  ]);
});

test("is used by key", async ({ page, member }) => {
  const wines = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(wines.byMonth);
  const january = button(page, /^Januar 2026: 21,/);
  await hydrated(january);
  await january.focus();
  // Months without entries are there as well.
  await page.keyboard.press("ArrowRight");
  await expect(button(page, /^Februar 2026: 0,/)).toBeFocused();
  await expect(page.getByRole("tooltip", { includeHidden: true })).toHaveText(
    "0Februar 2026, 0 Einträge",
  );
  await page.keyboard.press("Enter");
  await expect(dialog(page, "Februar 2026")).toContainText(
    "Dahinter steht kein Eintrag.",
  );
  await page.keyboard.press("Escape");
  await expect(button(page, /^Februar 2026: 0,/)).toBeFocused();
  await page.keyboard.press("End");
  await expect(button(page, /^April 2026: 57,/)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(entries(page, "April 2026")).toHaveCount(6);
  await page.keyboard.press("Escape");
  await expect(dialog(page, "April 2026")).toHaveCount(0);
});

test("shows both groups of a part, and either of them alone", async ({
  page,
  member,
}) => {
  const wines = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(wines.byMonth + wines.second);
  await expect(page.getByRole("list", { name: "Legende" })).toHaveText(
    "Rot42Weiß36",
  );
  const part = button(page, /^April 2026, Weiß: 27, 3 Einträge/);
  await hydrated(part);
  await part.click();
  await expect(entries(page, "April 2026, Weiß")).toHaveCount(3);
  await chooseOption(
    dialog(page, "April 2026, Weiß").getByRole("combobox", { name: "Art" }),
    "Alle",
  );
  await expect(entries(page, "April 2026")).toHaveCount(6);
});

test("follows what is changed elsewhere", async ({ page, member }) => {
  const wines = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(wines.byKind);
  await hydrated(button(page, /^Rot: 42,/));
  const other = await openBeside(page, wines.byKind);
  await expect(button(other, /^Rot: 42,/)).toBeVisible();
  await expect(button(other, /^Ohne Angabe/)).toHaveCount(0);

  await page.bringToFront();
  await page.getByTitle("Eintrag anlegen").click();
  const form = dialog(page, "Neuer Eintrag");
  await form.getByRole("textbox").first().fill("Wein 13");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog(page, "Wein 13")).toBeVisible();
  await close(page, "Wein 13");
  await expect(
    button(page, /^Ohne Angabe: Kein Wert, 1 Eintrag,/),
  ).toBeVisible();
  await other.bringToFront();
  await expect(
    button(other, /^Ohne Angabe: Kein Wert, 1 Eintrag,/),
  ).toBeVisible();
});

test("fits a phone in every kind, with large text as well", async ({
  page,
  member,
}) => {
  const wines = addWines(member);
  await page.setViewportSize({ width: 375, height: 760 });
  await member.signIn();
  const kinds = ["saeulen", "balken", "linie", "ring", "kennzahl"];
  for (const size of ["100%", "200%"]) {
    for (const kind of kinds) {
      await goTo(page, `${wines.byName}&diagramm=${kind}`);
      const mark = page.locator("[data-mark]").first();
      await expect(mark).toBeVisible();
      await page.addStyleTag({ content: `html { font-size: ${size} }` });
      expect(await overflow(page), `${kind} ${size}`).toBeLessThanOrEqual(0);
    }
  }
  // Many columns move within the chart.
  await goTo(page, wines.byName);
  const last = button(page, /^Wein 1: 1,/);
  await hydrated(last);
  await expect(last).not.toBeInViewport();
  await last.click();
  await expect(entries(page, "Wein 1")).toHaveCount(1);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test("shows a chart on a page, whose entries open in their base", async ({
  page,
  member,
}) => {
  const wines = addWines(member);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  const create = async (path: string, data: object) => {
    const response = await page.request.post(`/api/v1/${path}`, {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { id: string }).id;
  };
  const view = await create(`bases/${wines.base}/tables/${wines.table}/views`, {
    name: "Je Art",
    presentation: "chart",
    options: { group: { fieldId: wines.kind } },
  });
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${member.workspace.id}' AND active LIMIT 1`,
  );
  const id = await create(`projects/${member.project.id}/pages`, {
    title: "Mit Diagramm",
    type,
    content: `::base[x]{base="${wines.base}" view="${view}"}`,
  });
  await page.goto(`${member.project.path}/dokumentation/${id}`);
  const block = page.getByRole("group", { name: /^Base: Sortiment/ });
  await block.getByRole("button", { name: /^Rot: 6,/ }).click();
  await expect(entries(page, "Rot")).toHaveCount(6);
  await dialog(page, "Rot")
    .getByRole("button", { name: /^Wein 4\b/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/tabellen/${wines.table}\\?`));
  await expect(page.getByRole("heading", { name: "Wein 4" })).toBeVisible();
});

test("makes a chart and a number from the page with the keyboard", async ({
  page,
  member,
}) => {
  addWines(member);
  await member.signIn();
  const response = await page.request.post(
    `/api/v1/projects/${member.project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: {
        title: "Mit Zahlen",
        type: psql(
          "postgres",
          `SELECT id FROM app.page_type WHERE workspace_id = '${member.workspace.id}' AND active LIMIT 1`,
        ),
        content: "Anfang.",
      },
    },
  );
  const { id } = (await response.json()) as { id: string };
  await page.goto(`${member.project.path}/dokumentation/${id}`);
  const field = page.getByRole("textbox", { name: "Inhalt der Seite" });
  const sheet = page.getByRole("dialog");
  for (const [name, own] of [
    ["Diagramm", /^Neues Diagramm/],
    ["Kennzahl", /^Neue Kennzahl/],
  ] as const) {
    await field.getByText("Anfang.").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type(`/${name.toLowerCase()}`);
    await expect(page.getByRole("option", { name, exact: true })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(
      sheet.getByRole("searchbox", { name: "Base suchen" }),
    ).toBeFocused();
    await page.keyboard.type("Sortiment");
    await expect(sheet.getByText("1 Base", { exact: true })).toBeAttached();
    await page.keyboard.press("Enter");
    await expect(sheet.getByRole("button", { name: own })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeHidden();
  }
  const blocks = page.getByRole("group", { name: /^Base: Sortiment/ });
  await expect(blocks).toHaveCount(2);
  // The last one was put above the first.
  await expect(
    blocks.last().getByRole("button", { name: /^Rot: 6,/ }),
  ).toBeVisible();
  await expect(blocks.first().getByText("12", { exact: true })).toBeVisible();
});
