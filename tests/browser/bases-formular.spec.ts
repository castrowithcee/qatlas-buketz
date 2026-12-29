import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import {
  addStore,
  frame,
  free,
  partId,
  SECRET,
  send,
  type Store,
} from "./apps";
import {
  expect,
  goTo,
  hydrated,
  type Member,
  reload,
  sql,
  test,
} from "./fixtures";
import { chooseOption } from "./choose-option";

const NOTE = "Inventur angestoßen";

const added = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const saved = (page: Page) =>
  expect(page.locator("[data-save-state=saved]")).toBeVisible();

/** A text field of the wines, and a button whose rule writes into it. */
function addStockTaking({ workspace, userId }: Member, store: Store) {
  const [note, button] = [randomUUID(), randomUUID()];
  const place = `'${workspace.id}', '${store.base}', '${store.table.wines}'`;
  const action = { type: "set_field", fieldId: note, value: NOTE };
  sql(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${note}', ${place}, 'Vermerk', 'text', 7), ('${button}', ${place}, 'Inventur', 'button', 8);
INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${button}', ${place}, 'Inventur anstoßen');
INSERT INTO app.automation (workspace_id, place_id, table_id, account_id, trigger_type, trigger_field, action)
  VALUES (${place}, '${userId}', 'entry.button_pressed', '${button}', '${JSON.stringify(action)}');`);
  return { note };
}

async function ordersOf(page: Page, store: Store, number: string) {
  const { data } = await send<{ data: { values: Record<string, unknown> }[] }>(
    page,
    "GET",
    `${store.at}/tables/${store.table.orders}/entries`,
  );
  return data.filter(({ values }) => values[store.field.number] === number);
}

test("builds a form and a button, and uses them with access to edit", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await member.signIn();
  const store = await addStore(page, member);
  const { note } = addStockTaking(member, store);
  const wines = partId();
  const today = free("Heute", "layout-dashboard", []);
  const app = await store.addApp(
    "Lager",
    [
      today,
      {
        ...{ id: wines, name: "Weine", symbol: "wine", kind: "list" },
        ...{ tableId: store.table.wines, blocks: [] },
      },
    ],
    false,
  );
  const settings = page.getByRole("complementary", { name: "Einstellungen" });

  await page.goto(`${app.inWorkspace}/bearbeiten`);
  const form = added(page, "Formular");
  await hydrated(form);
  await form.click();
  await chooseOption(
    settings.getByRole("combobox", { name: "Tabelle" }),
    "Bestellungen",
  );
  await settings.getByLabel("Titel", { exact: true }).fill("Neue Bestellung");
  await settings.getByRole("checkbox", { name: "Nummer ist Pflicht" }).check();
  await saved(page);
  // Nobody chooses an entry on this page, so the button gets its own.
  await added(page, "Knopf").click();
  await expect(
    settings.getByRole("combobox", { name: "Löst diese Regel aus" }),
  ).toContainText("Inventur anstoßen (");
  await saved(page);
  await settings
    .getByRole("list", { name: "Eintrag: gewählt" })
    .getByRole("button")
    .click();
  await settings.getByRole("button", { name: "Eintrag auswählen" }).click();
  const entries = page.getByRole("dialog", { name: "Eintrag", exact: true });
  await entries.getByRole("searchbox").fill("Nebbiolo Langhe");
  await expect(entries.getByText("1 Eintrag", { exact: true })).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(entries).toBeHidden();
  await expect(settings.getByText("Nebbiolo Langhe")).toBeVisible();
  await saved(page);

  await page.goto(`${app.inWorkspace}/bearbeiten/${wines}`);
  const button = added(page, "Knopf");
  await hydrated(button);
  await button.click();
  await expect(
    settings.getByLabel("Beschriftung", { exact: true }),
  ).toHaveValue("Inventur anstoßen");
  await saved(page);
  await added(page, "Veröffentlichen").click();
  const sheet = page.getByRole("dialog", { name: "Veröffentlichen" });
  await sheet.getByRole("button", { name: "Veröffentlichen" }).click();
  await expect(sheet).toBeHidden();
  await store.giveAccess(app, colleague.userId, "edit");

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(app.path);
    const order = other.getByRole("region", { name: "Neue Bestellung" });
    const number = order.getByRole("textbox", { name: "Nummer (Pflicht)" });
    const submit = order.getByRole("button", { name: "Absenden" });
    await hydrated(submit);

    await submit.click();
    await expect(number).toBeFocused();
    await expect(number).toHaveAttribute("aria-invalid", "true");

    // The server takes it, but its answer gets lost.
    await other.route(
      "**/submissions",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await number.fill("B-2001");
    await submit.click();
    const again = order.getByRole("button", { name: "Erneut senden" });
    await expect(again).toBeVisible();
    await expect(number).toHaveValue("B-2001");
    await again.click();
    await expect(
      order.getByRole("button", { name: "Weiteren Eintrag erfassen" }),
    ).toBeFocused();
    expect(await ordersOf(page, store, "B-2001")).toHaveLength(1);

    await other.setViewportSize({ width: 375, height: 740 });
    await order
      .getByRole("button", { name: "Weiteren Eintrag erfassen" })
      .press("Enter");
    await number.fill("B-2002");
    await chooseOption(
      order.getByRole("combobox", { name: "Status" }),
      "Versendet",
    );
    expect(
      await other.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
    await submit.click();
    await expect(order.getByText("Gesendet.").first()).toBeVisible();
    expect(await ordersOf(page, store, "B-2002")).toHaveLength(1);

    const noteOf = async (name: string) =>
      (await store.readEntry("wines", name)).values[note];
    const press = added(other, "Inventur anstoßen");
    expect(await other.content()).not.toContain("Nebbiolo Langhe");
    await press.click();
    await expect(other.getByText("Regel ausgeführt")).toBeVisible();
    await expect.poll(() => noteOf("Nebbiolo Langhe")).toBe(NOTE);
    expect(await noteOf("Riesling vom Kalkstein")).toBeUndefined();

    await other.setViewportSize({ width: 1280, height: 900 });
    await goTo(other, `${app.path}/${wines}`);
    await hydrated(press);
    await press.click();
    await expect.poll(() => noteOf("Riesling vom Kalkstein")).toBe(NOTE);
  } finally {
    await context.close();
  }
});

test("shows a form without sending to somebody who only views", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await store.addApp("Lager", [
    free("Heute", "layout-dashboard", [
      {
        ...frame(0, 0, 5, 7),
        type: "form",
        tableId: store.table.orders,
        title: "Neue Bestellung",
        fields: [{ fieldId: store.field.number }],
      },
    ]),
  ]);
  await store.giveAccess(app, colleague.userId, "view");
  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 375, height: 740 },
  });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(app.path);
    const order = other.getByRole("region", { name: "Neue Bestellung" });
    await expect(order.getByRole("textbox", { name: "Nummer" })).toBeDisabled();
    await expect(order.getByText(/der Zugang „Bearbeiten“/)).toBeVisible();
    await expect(order.getByRole("button")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

/** A page of the project with one paragraph, and the cursor in a line of its own below it. */
async function openPage(page: Page, { project, workspace }: Member) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const { id } = await send(page, "POST", `projects/${project.id}/pages`, {
    ...{ title: "Ablauf", type, content: "Anfang." },
  });
  const path = `${project.path}/dokumentation/${id}`;
  await page.goto(path);
  await text(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  return path;
}
const text = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });

/** From the slash menu to the settings, all with the keyboard. */
async function choose(page: Page, block: "Formular" | "Knopf") {
  await page.keyboard.type(`/${block.toLowerCase()}`);
  await expect(
    page.getByRole("option", { name: block, exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: `${block} einfügen` });
  await expect(
    sheet.getByRole("searchbox", { name: "Base suchen" }),
  ).toBeFocused();
  await page.keyboard.type(SECRET.base);
  await expect(sheet.getByText("1 Base", { exact: true })).toBeAttached();
  await page.keyboard.press("Enter");
  return sheet;
}

const letEdit = (
  { workspace }: Member,
  { userId }: { userId: string },
  store: Store,
) =>
  sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${store.base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));`);

test("puts a form into a page, and somebody else sends it once without losing a word", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await member.signIn();
  const store = await addStore(page, member);
  const path = await openPage(page, member);
  const sheet = await choose(page, "Formular");
  const table = sheet.getByRole("combobox", { name: "Tabelle", exact: true });
  await expect(table).toBeFocused();
  await chooseOption(table, "Bestellungen");
  await sheet.getByLabel("Titel", { exact: true }).fill("Neue Bestellung");
  await sheet.getByRole("checkbox", { name: "Nummer ist Pflicht" }).check();
  await sheet.getByRole("button", { name: "Einfügen" }).click();
  await expect(sheet).toBeHidden();
  const block = (of: Page) =>
    of.getByRole("group", { name: "Formular: Neue Bestellung" });
  await expect(block(page)).toBeVisible();
  await expect(page.getByText("Vom Server bestätigt")).toBeAttached();

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(path);
    await expect(other.getByText("Formular: Keine Berechtigung")).toBeVisible();
    await expect(block(other)).toHaveCount(0);
    expect(await other.content()).not.toContain("Neue Bestellung");

    letEdit(member, colleague, store);
    await other.setViewportSize({ width: 375, height: 740 });
    await reload(other);
    const number = block(other).getByRole("textbox", {
      name: "Nummer (Pflicht)",
    });
    await expect(number).toBeEditable();
    await expect(text(other)).toHaveAttribute("contenteditable", "true");
    await number.fill("B-3001");
    // What is typed there is no text of the page, and a change of the page does not take it away.
    await text(page).getByText("Anfang.").click();
    await page.keyboard.press("Home");
    await page.keyboard.type("Neuer ");
    await expect(text(other).getByText("Neuer Anfang.")).toBeVisible();
    await expect(number).toHaveValue("B-3001");
    await expect(number).toBeFocused();
    expect(
      await other.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);

    // The server takes it, but its answer gets lost.
    await other.route(
      "**/submissions",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await block(other).getByRole("button", { name: "Absenden" }).click();
    const again = block(other).getByRole("button", { name: "Erneut senden" });
    await expect(again).toBeVisible();
    await expect(number).toHaveValue("B-3001");
    await again.click();
    await expect(
      block(other).getByRole("button", { name: "Weiteren Eintrag erfassen" }),
    ).toBeFocused();
    expect(await ordersOf(page, store, "B-3001")).toHaveLength(1);
  } finally {
    await context.close();
  }
});

test("puts a button into a page, and somebody else sets off its rule there", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await member.signIn();
  const store = await addStore(page, member);
  const { note } = addStockTaking(member, store);
  letEdit(member, colleague, store);
  const path = await openPage(page, member);
  const sheet = await choose(page, "Knopf");
  await expect(
    sheet.getByRole("combobox", { name: "Löst diese Regel aus" }),
  ).toBeFocused();
  await expect(sheet.getByLabel("Beschriftung", { exact: true })).toHaveValue(
    "Inventur anstoßen",
  );
  await sheet.getByRole("button", { name: "Eintrag auswählen" }).click();
  const entries = page.getByRole("dialog", { name: "Eintrag", exact: true });
  await entries.getByRole("searchbox").fill("Kalkstein");
  await expect(entries.getByText("1 Eintrag", { exact: true })).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(entries).toBeHidden();
  await sheet.getByRole("button", { name: "Einfügen", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(added(page, "Inventur anstoßen")).toBeVisible();
  await expect(page.getByText("Vom Server bestätigt")).toBeAttached();

  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 375, height: 740 },
  });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    await goTo(other, path);
    const press = added(other, "Inventur anstoßen");
    await expect(press).toBeVisible();
    await expect(press).not.toHaveAttribute("aria-disabled", "true");
    await press.click();
    await expect(other.getByText("Regel ausgeführt")).toBeVisible();
    await expect
      .poll(async () => {
        const entry = await store.readEntry("wines", "Riesling vom Kalkstein");
        return entry.values[note];
      })
      .toBe(NOTE);
  } finally {
    await context.close();
  }
});
