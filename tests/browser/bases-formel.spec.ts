import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, hydrated, openBeside, reload, sql, test } from "./fixtures";
import { chooseOption } from "./choose-option";

type Owner = { userId: string; workspace: { id: string; name: string } };

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

/** A base the account manages: wines, their winemakers and what is in stock. */
function addCellar({ userId, workspace }: Owner) {
  const base = randomUUID();
  const [wines, makers] = [randomUUID(), randomUUID()];
  const ids = {
    name: randomUUID(),
    price: randomUUID(),
    stock: randomUUID(),
    makerName: randomUUID(),
    region: randomUUID(),
    anna: randomUUID(),
    riesling: randomUUID(),
    sekt: randomUUID(),
  };
  const field = (
    id: string,
    table: string,
    name: string,
    type: string,
    position: number,
    format = "NULL",
    currency = "NULL",
  ) =>
    `('${id}', '${workspace.id}', '${base}', '${table}', '${name}', '${type}', ${position}, ${format}, ${currency})`;
  const entry = (
    id: string,
    table: string,
    doc: Record<string, unknown>,
    position: number,
  ) =>
    `('${id}', '${workspace.id}', '${base}', '${table}', '${JSON.stringify(doc)}', ${position})`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Keller ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', ${role("project_manager")});
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${wines}', '${workspace.id}', '${base}', 'Weine', 1), ('${makers}', '${workspace.id}', '${base}', 'Winzer', 2);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format, currency) VALUES
  ${[
    field(ids.name, wines, "Name", "text", 1),
    field(ids.price, wines, "Preis", "number", 2, "'currency'", "'EUR'"),
    field(ids.stock, wines, "Bestand", "number", 3, "'plain'"),
    field(ids.makerName, makers, "Name", "text", 1),
    field(ids.region, makers, "Region", "text", 2),
  ].join(",")};
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${[
    entry(
      ids.anna,
      makers,
      { [ids.makerName]: "Anna", [ids.region]: "Mosel" },
      1,
    ),
    entry(
      ids.riesling,
      wines,
      { [ids.name]: "Riesling", [ids.price]: 12.5, [ids.stock]: 4 },
      1,
    ),
    entry(
      ids.sekt,
      wines,
      { [ids.name]: "Sekt", [ids.price]: 9, [ids.stock]: 0 },
      2,
    ),
  ].join(",")};`);
  const root = `/api/v1/bases/${base}/tables/${wines}`;
  const headers = () => ({
    Origin: baseUrl,
    "Idempotency-Key": randomUUID(),
  });
  const path = `/workspaces/${workspace.id}/bases/${base}/tabellen/${wines}`;
  return {
    ids,
    path,
    /** The link from a wine to its winemaker, as an agent would set it up. */
    async addMaker(page: Page) {
      const made = await page.request.post(`${root}/fields`, {
        headers: headers(),
        data: {
          name: "Winzer",
          type: "link",
          link: { kind: "entry", tableId: makers, multiple: false },
        },
      });
      expect(made.status(), await made.text()).toBe(201);
      const { id } = (await made.json()) as { id: string };
      const linked = await page.request.patch(
        `${root}/entries/${ids.riesling}`,
        {
          headers: headers(),
          data: { version: 1, values: { [id]: [ids.anna] } },
        },
      );
      expect(linked.status(), await linked.text()).toBe(200);
    },
    async rename(page: Page, fieldId: string, name: string) {
      const response = await page.request.patch(`${root}/fields/${fieldId}`, {
        headers: headers(),
        data: { version: 1, name },
      });
      expect(response.status(), await response.text()).toBe(200);
    },
  };
}

const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true });
const formula = (sheet: Locator) =>
  sheet.getByRole("textbox", { name: "Formel" });

async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

/** Creates a formula field on the page of the fields and waits for its line. */
async function addFormula(
  page: Page,
  name: string,
  text: string,
  result: RegExp,
  format?: "Betrag",
) {
  const main = page.getByRole("main");
  const add = button(main, "Feld");
  await hydrated(add);
  await add.click();
  const first = page.getByRole("dialog", { name: "Feld anlegen" });
  await first.getByLabel("Name", { exact: true }).fill(name);
  await chooseOption(first.getByLabel(/^Typ/), "Formel");
  const sheet = page.getByRole("dialog", { name: "Formelfeld anlegen" });
  await expect(sheet.getByLabel("Name", { exact: true })).toHaveValue(name);
  await formula(sheet).click();
  await page.keyboard.type(text);
  await expect(sheet.locator("output")).toContainText(result);
  if (format) {
    await sheet
      .getByRole("group", { name: "Format" })
      .getByText(format)
      .click();
    await expect(sheet.locator("output")).toContainText("€");
  }
  await expectNoOverflow(page);
  await button(sheet, "Anlegen").click();
  await expect(sheet).toBeHidden();
  await expect(
    main
      .getByRole("list", { name: "Felder" })
      .getByRole("listitem")
      .filter({ hasText: `${name}Formel` }),
  ).toBeVisible();
}

for (const width of [375, 1280]) {
  test(`builds formulas and sees their results at ${width} pixels`, async ({
    page,
    member,
  }) => {
    const cellar = addCellar(member);
    await member.signIn();
    await page.setViewportSize({ width, height: 800 });
    await cellar.addMaker(page);
    await page.goto(`${cellar.path}/felder`);

    await addFormula(page, "Lagerwert", "{Preis} * {Bestand}", /50/, "Betrag");
    await addFormula(
      page,
      "Etikettentext",
      'LET(herkunft, {Winzer.Region}, UPPER({Name}) & " aus " & herkunft & ", " & {Preis})',
      /RIESLING aus Mosel, 12,5/,
    );
    await addFormula(page, "Flaschenpreis", "{Preis} / {Bestand}", /3,1/);

    const table = await openBeside(page, cellar.path);
    await table.setViewportSize({ width, height: 800 });
    const expected = [/50,00/, /RIESLING aus Mosel, 12,5/, /3,1/] as const;
    if (width < 768) {
      // A phone has the values in the sheet of an entry.
      const open = button(table.getByRole("main"), /^Riesling/);
      await hydrated(open);
      await open.click();
      const riesling = table.getByRole("dialog", { name: "Riesling" });
      for (const value of expected) await expect(riesling).toContainText(value);
      await button(riesling, "Schließen").click();
      await button(table.getByRole("main"), /^Sekt/).click();
      await expect(table.getByRole("dialog", { name: "Sekt" })).toContainText(
        "Fehler: ",
      );
    } else {
      const rows = table.getByRole("table");
      const riesling = rows.getByRole("row").filter({ hasText: "Riesling" });
      for (const value of expected) await expect(riesling).toContainText(value);
      await expect(
        rows.getByRole("row").filter({ hasText: "Sekt" }),
      ).toContainText("Fehler: ");
    }
    await expectNoOverflow(table);
  });
}

test("keeps the formula when a field is renamed while it is open", async ({
  page,
  member,
}) => {
  const cellar = addCellar(member);
  await member.signIn();
  await page.goto(`${cellar.path}/felder`);
  await addFormula(page, "Lagerwert", "{Preis} * {Bestand}", /50/);

  const edit = button(
    page.getByRole("main"),
    "Formel von Lagerwert bearbeiten",
  );
  await hydrated(edit);
  await edit.click();
  const sheet = page.getByRole("dialog", { name: "Feld Lagerwert" });
  await expect(formula(sheet).locator(".formula-chip")).toHaveText([
    "Preis",
    "Bestand",
  ]);
  await cellar.rename(page, cellar.ids.price, "Einkauf");
  await expect(formula(sheet).locator(".formula-chip")).toHaveText([
    "Einkauf",
    "Bestand",
  ]);
  await formula(sheet).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("{Einkauf} * {Bestand} * 2");
  await expect(sheet.locator("output")).toContainText("100");
  await button(sheet, "Übernehmen").click();
  await expect(sheet).toBeHidden();
  await reload(page);
  await expect(page.getByRole("list", { name: "Felder" })).toContainText(
    "Einkauf * Bestand * 2",
  );
});
