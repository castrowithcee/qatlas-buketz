import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { addStore, frame, free, partId, send, type Store } from "./apps";
import { expect, goTo, hydrated, type Member, sql, test } from "./fixtures";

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
  await expect(added(page, "Knopf")).toHaveCount(0);
  await form.click();
  await settings
    .getByRole("combobox", { name: "Tabelle" })
    .selectOption({ label: "Bestellungen" });
  await settings.getByLabel("Titel", { exact: true }).fill("Neue Bestellung");
  await settings.getByRole("checkbox", { name: "Nummer ist Pflicht" }).check();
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
    await order
      .getByRole("combobox", { name: "Status" })
      .selectOption({ label: "Versendet" });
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

    await other.setViewportSize({ width: 1280, height: 900 });
    await goTo(other, `${app.path}/${wines}`);
    const press = added(other, "Inventur anstoßen");
    await hydrated(press);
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
    await expect(order.getByText(/den Zugang „Bearbeiten“/)).toBeVisible();
    await expect(order.getByRole("button")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
