import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, hydrated, reload, sql, test } from "./fixtures";

type Owner = { userId: string; workspace: { id: string; name: string } };

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * A base with a table of wines, whose fields are the name, "Rückseite", "Etikett", "Preis" and "Art". Every
 * second wine is red, and those of `labelled`, by their number from 1, have a file in "Etikett".
 */
function addWines(
  { userId, workspace }: Owner,
  count: number,
  labelled: number[] = [],
) {
  const [base, table, name, back, label, price, kind, red, white] = Array.from(
    { length: 9 },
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
  ('${back}', ${place}, 'Rückseite', 'file', 2, NULL),
  ('${label}', ${place}, 'Etikett', 'file', 3, NULL),
  ('${price}', ${place}, 'Preis', 'number', 4, 'plain'),
  ('${kind}', ${place}, 'Art', 'single_select', 5, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES
  ('${red}', ${place}, '${kind}', 'Rot', 'red', 1), ('${white}', ${place}, '${kind}', 'Weiß', 'yellow', 2);
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT ${place}, jsonb_build_object('${name}', 'Wein ' || n, '${price}', n,
           '${kind}', CASE WHEN n % 2 = 0 THEN '${red}' ELSE '${white}' END), n
    FROM generate_series(1, ${count}) n;`);
  for (const n of labelled) {
    const file = randomUUID();
    const key = file.replaceAll("-", "");
    sql(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES ('${file}', '${workspace.id}', '${base}', 'etikett-${n}.png');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  VALUES ('${file}', '${workspace.id}', 1, 'etikett-${n}.png', 'image/png', ${PNG.length}, repeat('0', 64),
          '${key.slice(0, 2)}/${key.slice(2, 4)}/${key}', 'unscanned');
INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, field_id, file_id, position)
  SELECT workspace_id, base_id, id, '${label}', '${file}', 1 FROM app.base_entry
   WHERE table_id = '${table}' AND position = ${n};
COMMIT;`);
  }
  return {
    path: `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
    kind,
  };
}

/** The files above are in no storage. */
const serveImages = (page: Page) =>
  page.route(/\/api\/v1\/files\/[^/]+\/content/, (route) =>
    route.fulfill({ contentType: "image/png", body: PNG }),
  );

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const menu = (page: Page) => page.locator("[popover]:popover-open");
const item = (page: Page, name: string, group?: string) =>
  (group ? menu(page).getByRole("group", { name: group }) : menu(page))
    .locator("[role^=menuitem]")
    .filter({ hasText: new RegExp(`^${name}$`) });
const cards = (page: Page) => page.locator("[data-card]");
const card = (page: Page, name: string) =>
  cards(page).getByRole("button", { name: new RegExp(`^${name}\\b`) });
const entryOf = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
const expectNoOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
/** How many cards stand in the first row. */
const columns = (page: Page) =>
  page
    .getByRole("list", { name: "Einträge" })
    .evaluate(
      (list) => getComputedStyle(list).gridTemplateColumns.split(" ").length,
    );

test("saves a gallery with its image, size and fields", async ({
  page,
  member,
}) => {
  const base = addWines(member, 6, [1, 4]);
  await serveImages(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(base.path);
  const add = button(page, "Neue Ansicht");
  await hydrated(add);
  await add.click();
  await item(page, "Galerie").click();
  const name = page.getByRole("textbox", { name: "Name der Ansicht" });
  await expect(name).toBeFocused();
  await name.fill("Mit Bild");
  await name.press("Enter");
  await expect(name).toBeHidden();

  // The first field with files has none, so all cards look the same.
  await expect(cards(page)).toHaveCount(6);
  await expect(cards(page).locator("img")).toHaveCount(0);
  await expect(card(page, "Wein 1")).toHaveText("Wein 1Preis: 1Art: Weiß");
  await button(page, "Anzeige").click();
  await item(page, "Etikett", "Bild aus").click();
  await item(page, "Klein", "Kartengröße").click();
  await item(page, "Preis", "Felder zeigen").click();
  await page.keyboard.press("Escape");
  const expectAsChosen = async () => {
    await expect(cards(page).locator("img")).toHaveCount(2);
    await expect(card(page, "Wein 4").locator("img")).toBeVisible();
    await expect(card(page, "Wein 2").locator("img")).toHaveCount(0);
    await expect(card(page, "Wein 1")).toHaveText("Wein 1Art: Weiß");
    const heights = await cards(page).evaluateAll((all) =>
      all.map((one) => Math.round(one.getBoundingClientRect().height)),
    );
    expect(new Set(heights).size).toBe(1);
  };
  await expectAsChosen();
  // With it come the views as they are after the renaming.
  await expect(page).toHaveURL(/[?&]felder=/);
  await button(page, "Speichern").click();
  await expect(page.getByText("Ansicht „Mit Bild“ gespeichert.")).toBeVisible();

  await reload(page);
  await expectAsChosen();
  await expect(button(page, "Speichern")).toHaveCount(0);
  await hydrated(button(page, "Anzeige"));
  await button(page, "Anzeige").click();
  await expect(item(page, "Klein", "Kartengröße")).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("goes from card to card by key and opens entries in the order of the view", async ({
  page,
  member,
}) => {
  const base = addWines(member, 9);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(`${base.path}?darstellung=galerie&gruppe=${base.kind}`);
  // Red are 2, 4, 6 and 8, below them come the white ones.
  const first = card(page, "Wein 2");
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(card(page, "Wein 4")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(button(page, /^Rot\s*4$/)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+End");
  await expect(card(page, "Wein 9")).toBeFocused();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowRight");
  for (let n = 0; n < 3; n++) await page.keyboard.press("ArrowRight");
  await expect(card(page, "Wein 8")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entryOf(page, "Wein 8")).toBeVisible();
  await entryOf(page, "Wein 8")
    .getByRole("button", { name: "Nächster Eintrag" })
    .click();
  await expect(entryOf(page, "Wein 1")).toBeVisible();
});

test("draws the cards in sight alone, down to the last of 5,000", async ({
  page,
  member,
}) => {
  const base = addWines(member, 5_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(`${base.path}?darstellung=galerie`);
  const first = card(page, "Wein 1");
  await hydrated(first);
  // As far as all of them reach.
  await expect
    .poll(() =>
      page.getByRole("list", { name: "Einträge" }).evaluate((list) => {
        const row = list.querySelector("[data-card]")!.getBoundingClientRect();
        const columns =
          getComputedStyle(list).gridTemplateColumns.split(" ").length;
        const all = list.getBoundingClientRect().height;
        return Math.abs(all - Math.ceil(5_000 / columns) * row.height) < 5;
      }),
    )
    .toBe(true);
  await first.focus();
  await page.keyboard.press("Control+End");
  const last = page.locator('[data-line="4999"]');
  await expect(last).toContainText("Wein 5000");
  await expect(last).toBeInViewport();
  expect(await cards(page).count()).toBeLessThanOrEqual(120);
  await page.keyboard.press("Control+Home");
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport();
});

test("is of use on a phone in all sizes, with large text as well", async ({
  page,
  member,
}) => {
  const base = addWines(member, 6, [1]);
  await serveImages(page);
  await page.setViewportSize({ width: 375, height: 760 });
  await member.signIn();
  await page.goto(`${base.path}?darstellung=galerie&karten=klein`);
  await expect(card(page, "Wein 1")).toBeVisible();
  expect(await columns(page)).toBe(2);
  await expectNoOverflow(page);
  await page.goto(`${base.path}?darstellung=galerie&karten=gross`);
  await expect(card(page, "Wein 1")).toBeVisible();
  expect(await columns(page)).toBe(1);
  await expectNoOverflow(page);

  await page.goto(`${base.path}?darstellung=galerie`);
  const actions = button(page, "Aktionen für Wein 1");
  await hydrated(actions);
  await actions.click();
  await item(page, "Auswählen").click();
  await page.getByRole("checkbox", { name: "„Wein 2“ auswählen" }).click();
  await expect(page.getByRole("group", { name: "Auswahl" })).toContainText(
    "2 ausgewählt",
  );
  await expectNoOverflow(page);
  await button(page, "Auswahl aufheben").click();

  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await expect.poll(() => columns(page)).toBe(1);
  await expectNoOverflow(page);
  await card(page, "Wein 2").click();
  await expect(entryOf(page, "Wein 2")).toBeVisible();
});
