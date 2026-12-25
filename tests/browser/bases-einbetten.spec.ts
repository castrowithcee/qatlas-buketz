import { randomBytes, randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, goTo, reload, sql, test, type Member } from "./fixtures";

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const block = (page: Page) => page.getByRole("group", { name: /^Base: Lager/ });
const row = (page: Page, name: string) =>
  block(page).getByRole("rowheader").filter({ hasText: name });
/** In a row or, on a phone, on a card. */
const entry = (page: Page, name: string) =>
  block(page).getByText(name).filter({ visible: true }).first();

/** A base that the account manages, with one table, a name, a number and two entries. */
function addBase({ userId, workspace }: Member) {
  const [base, table, name, stock, drill, screw] = Array.from(
    { length: 6 },
    () => randomUUID(),
  );
  const title = `Lager ${workspace.name}`;
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', '${title}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${name}', ${place}, 'Name', 'text', 1, NULL), ('${stock}', ${place}, 'Bestand', 'number', 2, 'plain');
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ('${drill}', ${place}, '{"${name}":"Bohrer","${stock}":3}', 1),
  ('${screw}', ${place}, '{"${name}":"Schraube","${stock}":90}', 2);`);
  return {
    id: base!,
    title,
    stock: `${drill}:${stock}`,
    path: `/workspaces/${workspace.id}/bases/${base}`,
    held: () =>
      psql(
        "postgres",
        `SELECT doc->>'${stock}' FROM app.base_entry WHERE id = '${drill}'`,
      ).trim(),
  };
}

async function addPage(
  page: Page,
  { project, workspace }: Member,
  content: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Mit Base", type, content },
    },
  );
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  return `${project.path}/dokumentation/${id}`;
}

test("embeds a base with the keyboard, keeps its filter and changes an entry in place", async ({
  page,
  member,
  colleague,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await member.signIn();
  const base = addBase(member);
  const path = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await field(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/base");
  await expect(
    page.getByRole("option", { name: "Base", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("searchbox", { name: "Base suchen" }),
  ).toBeFocused();
  await page.keyboard.type(base.title);
  await expect(sheet.getByText("1 Base", { exact: true })).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(
    sheet.getByRole("button", { name: /^Eigene Ansicht/ }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(row(page, "Bohrer")).toBeVisible();
  await expect(row(page, "Schraube")).toBeVisible();

  await block(page)
    .getByRole("columnheader", { name: "Bestand", exact: true })
    .getByRole("button")
    .click();
  const menu = page.locator("[popover]:popover-open");
  const item = (name: string) =>
    menu
      .locator("[role^=menuitem]")
      .filter({ hasText: new RegExp(`^${name}$`) });
  await item("Danach filtern").click();
  await item("bis").click();
  const value = menu.getByLabel("Bestand: eigener Wert");
  await value.fill("5");
  await value.press("Enter");
  await expect(row(page, "Schraube")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(block(page).getByText(/Nur in deinem Fenster/)).toHaveCount(0);
  await expect
    .poll(() =>
      psql(
        "postgres",
        `SELECT jsonb_array_length(options->'filter'->'conditions') FROM app.base_page_view WHERE base_id = '${base.id}'`,
      ).trim(),
    )
    .toBe("1");
  await expect(page.getByText("Vom Server bestätigt")).toBeVisible();

  await reload(page);
  await expect(row(page, "Bohrer")).toBeVisible();
  await expect(row(page, "Schraube")).toHaveCount(0);

  // The keys of a cell change the entry and not the text around the block.
  const cell = block(page).locator(`[data-cell="${base.stock}"]`);
  await cell.focus();
  await page.keyboard.press("Enter");
  const input = menu.getByRole("spinbutton");
  await expect(input).toBeFocused();
  await input.fill("4");
  await input.press("Enter");
  await expect.poll(base.held).toBe("4");
  await expect(cell).toContainText("4");
  await page.keyboard.press("Delete");
  await expect.poll(base.held).not.toBe("4");
  await expect(field(page).getByText("Anfang.")).toBeVisible();
  await expect(block(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const theirs = await context.newPage();
    const asked: string[] = [];
    theirs.on("request", (request) => asked.push(request.url()));
    await theirs.goto(path);
    await expect(field(theirs).getByText("Anfang.")).toBeVisible();
    await expect(theirs.getByText("Base: Keine Berechtigung")).toBeVisible();
    expect(await theirs.content()).not.toContain(base.title);
    expect(asked.filter((url) => url.includes(base.id))).toEqual([]);
  } finally {
    await context.close();
  }

  // The worker derives it from the text.
  await expect
    .poll(
      () =>
        psql(
          "postgres",
          `SELECT count(*) FROM app.page_base_usage WHERE base_id = '${base.id}'`,
        ).trim(),
      { timeout: 40_000 },
    )
    .toBe("1");
  await goTo(page, `${base.path}/verwendung`);
  await expect(page.getByRole("link", { name: "Mit Base" })).toBeVisible();
});

test("follows a base into the trash and back, and fits on a phone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await member.signIn();
  const base = addBase(member);
  const path = await addPage(
    page,
    member,
    `${"Ein Absatz.\n\n".repeat(60)}::base[x]{base="${base.id}"}`,
  );
  let loaded = 0;
  page.on("request", (request) => {
    if (request.url().includes("/einbettung?")) loaded++;
  });
  await page.goto(path);
  await expect(block(page)).toBeAttached();
  await expect(page.getByText("Vom Server bestätigt")).toBeAttached();
  expect(loaded).toBe(0);
  await block(page).scrollIntoViewIfNeeded();
  await expect(entry(page, "Bohrer")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);

  const change = async (method: "delete" | "post", at = "") => {
    const version = psql(
      "postgres",
      `SELECT version FROM app.base WHERE id = '${base.id}'`,
    ).trim();
    const response = await page.request[method](
      `/api/v1/bases/${base.id}${at}`,
      {
        headers: {
          Origin: baseUrl,
          "Idempotency-Key": randomUUID(),
          "If-Match": version,
        },
        ...(method === "post" && { data: {} }),
      },
    );
    expect(response.ok(), await response.text()).toBe(true);
  };
  await change("delete");
  await expect(page.getByText("Base: Keine Berechtigung")).toBeVisible({
    timeout: 40_000,
  });
  await expect(block(page)).toHaveCount(0);
  await change("post", "/restore");
  await expect(entry(page, "Bohrer")).toBeVisible({
    timeout: 40_000,
  });
});

test("shows a base to everybody only after a preview, until it is ended", async ({
  page,
  member,
  browser,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await member.signIn();
  const base = addBase(member);
  sql(`UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager')
 WHERE place_id = '${member.project.id}' AND user_id = '${member.userId}';`);
  const path = await addPage(page, member, `::base[x]{base="${base.id}"}`);
  const token = randomBytes(24).toString("base64url");
  sql(`INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token)
VALUES (gen_random_uuid(), '${member.workspace.id}', '${member.project.id}', '${path.split("/").at(-1)}', '${token}');`);

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    const theirs = await context.newPage();
    const content = theirs.getByRole("article");
    // The worker takes a moment to follow.
    const shows = (text: string) =>
      expect(async () => {
        await theirs.goto(`/s/${token}`);
        await expect(content).toContainText(text, { timeout: 1_000 });
      }).toPass();
    await shows("Nicht öffentlich");
    await expect(theirs.locator("body")).not.toContainText("Lager");

    await page.goto(path);
    await expect(entry(page, "Bohrer")).toBeVisible();
    await block(page)
      .getByRole("button", { name: `Base „${base.title}“ auf dieser Seite` })
      .click();
    await page
      .getByRole("menuitem", { name: /^Auf der öffentlichen Seite/ })
      .click();
    const sheet = page.getByRole("dialog", {
      name: `„${base.title}“ auf der öffentlichen Seite`,
    });
    await sheet.getByRole("button", { name: /^Öffentlich zeigen/ }).click();
    await expect(sheet).toContainText("Name (Text), Bestand (Zahl)");
    await expect(sheet).toContainText("2 Einträge");
    await expect(sheet).toContainText("Alle Einträge der Tabelle");
    // The same key again confirms nothing, the question is to be read first.
    await expect(
      sheet.getByRole("group", { name: "Für alle im Internet lesbar machen?" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    const confirm = sheet.getByRole("button", { name: "Öffentlich zeigen" });
    await expect(confirm).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");
    const end = sheet.getByRole("button", { name: /^Nicht mehr zeigen/ });
    await expect(end).toBeFocused();

    await shows("Bohrer");
    await expect(
      content.getByRole("columnheader", { name: "Bestand" }),
    ).toBeVisible();
    await theirs.setViewportSize({ width: 375, height: 740 });
    await expect
      .poll(() => theirs.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);

    await end.click();
    await expect(end).toHaveCount(0);
    await theirs.goto(`/s/${token}`);
    await expect(content).toContainText("Nicht öffentlich");
    await expect(content).not.toContainText("Bohrer");
  } finally {
    await context.close();
  }
});

test("makes a base from the page with the keyboard, after it said who gets access", async ({
  page,
  member,
  colleague,
  browser,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await member.signIn();
  const path = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await field(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/neue base");
  await expect(page.getByRole("option", { name: "Neue Base" })).toBeVisible();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Neue Base" });
  const name = sheet.getByRole("textbox", { name: "Name" });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Neue Base");
  const access = sheet.getByRole("list", { name: "Zugriff erhalten" });
  await expect(access.getByRole("listitem")).toHaveText([
    new RegExp(`${colleague.name}.*Bearbeiter`),
  ]);
  await expect(sheet.getByText(/außer dir 1 Person\./)).toBeVisible();
  const title = `Lager neu ${member.workspace.name}`;
  await page.keyboard.type(title);
  await expect(name).toHaveValue(title);
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(block(page)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);
  await expect(page.getByText("Vom Server bestätigt")).toBeAttached();

  const base = psql(
    "postgres",
    `SELECT id FROM app.base WHERE workspace_id = '${member.workspace.id}'`,
  ).trim();
  const basePath = `/workspaces/${member.workspace.id}/bases/${base}`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await goTo(page, `/workspaces/${member.workspace.id}/bases`);
  await expect(
    page.getByText(title).filter({ visible: true }).first(),
  ).toBeVisible();

  // Ready for use at its place.
  await goTo(page, path);
  await expect(block(page)).toBeVisible();
  await block(page).getByRole("button", { name: "Eintrag anlegen" }).click();
  await expect(
    block(page).getByRole("textbox", { name: "Name" }),
  ).toBeFocused();
  await page.keyboard.type("Erster");
  await page.keyboard.press("Enter");
  await expect(row(page, "Erster")).toBeVisible();
  await expect
    .poll(() =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.base_entry WHERE base_id = '${base}'`,
      ).trim(),
    )
    .toBe("1");

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const theirs = await context.newPage();
    await theirs.goto(path);
    await expect(entry(theirs, "Erster")).toBeVisible();
    await goTo(theirs, basePath);
    await expect(
      theirs.getByText(title).filter({ visible: true }).first(),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
