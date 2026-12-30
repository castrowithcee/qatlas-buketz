import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, hydrated, reload, sql, test } from "./fixtures";
import { chooseOption, choosePerson } from "./choose-option";

type Owner = { userId: string; workspace: { id: string } };

/** A base with two entries that the accounts may edit, and nothing in its history yet. */
function addBase({ userId, workspace }: Owner, colleagueId: string) {
  const [base, table, name, place] = Array.from({ length: 4 }, () =>
    randomUUID(),
  ) as [string, string, string, string];
  const ids = [randomUUID(), randomUUID()];
  const at = `'${workspace.id}', '${base}', '${table}'`;
  const editor = (id: string) =>
    `('${base}', '${workspace.id}', 'base', '${id}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'))`;
  const doc = (title: string) =>
    JSON.stringify({ [name]: title, [place]: "Halle" });
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ${editor(userId)}, ${editor(colleagueId)};
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${name}', ${at}, 'Name', 'text', 1), ('${place}', ${at}, 'Ort', 'text', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ('${ids[0]}', ${at}, '${doc("Bohrer")}', 1), ('${ids[1]}', ${at}, '${doc("Säge")}', 2);`);
  return {
    path: `/workspaces/${workspace.id}/bases/${base}`,
    /** As this account does it. */
    async move(page: Page, n: number, to: string) {
      const response = await page.request.patch(
        `/api/v1/bases/${base}/tables/${table}/entries/${ids[n]}`,
        {
          headers: {
            Origin: baseUrl,
            "If-Match": "1",
            "Idempotency-Key": randomUUID(),
          },
          data: { values: { [place]: to } },
        },
      );
      expect(response.status(), await response.text()).toBe(200);
    },
    moveAs(accountId: string, n: number, to: string) {
      sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true);
UPDATE app.base_entry SET doc = doc || '${JSON.stringify({ [place]: to })}'::jsonb WHERE id = '${ids[n]}';
COMMIT;`);
    },
    placeOf: (n: number) =>
      psql(
        "postgres",
        `SELECT doc ->> '${place}' FROM app.base_entry WHERE id = '${ids[n]}'`,
      ),
  };
}

const fitsWidth = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);

for (const width of [375, 1280]) {
  test(`groups changes, shows, filters and takes them back at ${width} pixels`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const base = addBase(member, colleague.userId);
    await member.signIn();
    await base.move(page, 0, "Keller");
    await base.move(page, 1, "Dach");
    base.moveAs(colleague.userId, 0, "Hof");

    await page.goto(base.path);
    const history = page.getByRole("link", { name: "Verlauf", exact: true });
    await hydrated(history);
    await history.click();
    await expect(page).toHaveURL(new RegExp(`${base.path}/verlauf$`));
    const lines = page.locator("li[data-line]");
    const mine = lines.filter({ hasText: "hat 2 Einträge geändert: Ort" });
    await expect(mine).toBeVisible();
    await expect(lines).toHaveCount(2);

    const toggle = mine.getByRole("button", { name: "Einzelheiten zeigen" });
    await hydrated(toggle);
    await toggle.click();
    await expect(mine.getByRole("link", { name: "Säge" })).toBeVisible();
    await expect(mine).toContainText("Keller");
    await fitsWidth(page);

    const person = page.getByRole("combobox", { name: "Person" });
    await hydrated(person);
    await choosePerson(person, colleague.name);
    await expect(page).toHaveURL(/person=/);
    await expect(lines).toHaveCount(1);
    await expect(lines).toContainText(colleague.name);
    await chooseOption(person, "Alle");
    await expect(lines).toHaveCount(2);

    const back = mine.getByRole("button", {
      name: "Zurücknehmen",
      exact: true,
    });
    await hydrated(back);
    await back.click();
    const sheet = page.getByRole("dialog", { name: "Zurücknehmen" });
    await expect(sheet).toContainText("Bohrer, Ort: seitdem erneut geändert");
    await fitsWidth(page);
    await sheet.getByRole("button", { name: "Jetzt zurücknehmen" }).click();
    await expect(sheet).toContainText("Zurückgenommen.");
    await expect(sheet).toContainText("seitdem erneut geändert");
    await sheet.getByRole("button", { name: "Schließen" }).last().click();
    await expect(sheet).toBeHidden();
    await expect(mine).toContainText("Zurückgenommen von Browser");
    expect([base.placeOf(0), base.placeOf(1)]).toEqual(["Hof", "Halle"]);

    await reload(page);
    await expect(lines).toHaveCount(3);
    await fitsWidth(page);
  });

  test(`keeps the way to the history in its place when the script starts at ${width} pixels`, async ({
    page,
    browser,
    member,
    colleague,
  }) => {
    const viewport = { width, height: 800 };
    const base = addBase(member, colleague.userId);
    const placeIn = async (shown: Page) => {
      await shown.setViewportSize(viewport);
      await shown.goto(base.path);
      const history = shown.getByRole("link", { name: "Verlauf", exact: true });
      await expect(history).toBeVisible();
      return history;
    };
    const plain = await browser.newContext({ javaScriptEnabled: false });
    await colleague.signIn(plain);
    const before = await (await placeIn(await plain.newPage())).boundingBox();
    await plain.close();

    await member.signIn();
    const history = await placeIn(page);
    // It comes with the script, beside the link.
    await expect(page.locator('[data-tip="Eintrag anlegen"]')).toBeVisible();
    const after = await history.boundingBox();
    expect(Math.abs(after!.x - before!.x)).toBeLessThan(1);
    expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
  });
}
