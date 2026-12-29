import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import {
  addLager,
  addStore,
  frame,
  free,
  heading,
  pages,
  partId,
  region,
  send,
  type Store,
} from "./apps";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";
import { lift, pull } from "./touch";
import { chooseOption } from "./choose-option";

const FIRST = "Riesling vom Kalkstein";
const LAST = "Nebbiolo Langhe";

const row = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Weine", exact: true })
    .getByRole("button", { name: new RegExp(`^${name}`) });
const rows = (page: Page) =>
  page.getByRole("list", { name: "Weine", exact: true }).getByRole("button");
const search = (page: Page) =>
  page.getByRole("searchbox", { name: "Weine suchen" });
const stock = (within: Page | Locator) =>
  within.getByRole("spinbutton", { name: "Bestand" });
const undo = (within: Page | Locator) =>
  within.getByRole("button", { name: "Rückgängig" });
/** The address of the page with the wines. */
const winesOf = (app: { path: string; pages: { id: string }[] }) =>
  `${app.path}/${app.pages[1]!.id}`;
const stockOf = async (store: Store, name: string) =>
  (await store.readEntry("wines", name)).values[store.field.stock];

test("searches and chooses beside the entry, and shows the same one again after a reload", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  await page.goto(winesOf(app));
  await expect(region(page, FIRST)).toBeVisible();
  await expect(rows(page)).toHaveCount(5);
  await expect(row(page, FIRST)).toHaveAttribute("aria-current", "true");
  await expect(row(page, FIRST)).toContainText("Weingut Sander");
  const list = (await rows(page).first().boundingBox())!;
  const details = (await region(page, FIRST).boundingBox())!;
  expect(details.x).toBeGreaterThan(list.x + list.width);

  await hydrated(search(page));
  // Also by the value below the name.
  await search(page).fill("Cascina");
  await expect(rows(page)).toHaveCount(2);
  await search(page).fill("Bier");
  await expect(page.getByText("Nichts gefunden.")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await search(page).fill("");
  await expect(rows(page)).toHaveCount(5);

  // The address changes, and the page stays the one that was loaded.
  await page.evaluate(() => {
    document.documentElement.dataset.same = "yes";
  });
  await row(page, LAST).click();
  await expect(region(page, LAST)).toContainText("Cascina Bertoldi");
  const { id } = await send<{ data: { id: string }[] }>(
    page,
    "GET",
    `apps/${app.id}/pages/${app.pages[1]!.id}/entries?q=Nebbiolo`,
  ).then(({ data }) => data[0]!);
  await expect(page).toHaveURL(`${winesOf(app)}?eintrag=${id}`);
  await expect(page.locator("html")).toHaveAttribute("data-same", "yes");
  await reload(page);
  await expect(region(page, LAST)).toBeVisible();
  await expect(row(page, LAST)).toHaveAttribute("aria-current", "true");

  // An entry of another table is the same as one that never was.
  const order = await store.readEntry("orders", "B-1039");
  for (const wrong of [order.id, randomUUID(), "keine"]) {
    await goTo(page, `${winesOf(app)}?eintrag=${wrong}`);
    await expect(
      page.getByText("Diesen Eintrag gibt es hier nicht"),
    ).toBeVisible();
    await expect(page.getByRole("definition")).toHaveCount(0);
  }
});

test("is used with the keyboard alone", async ({ page, member }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const app = await addLager(page, await addStore(page, member));
  await page.goto(winesOf(app));
  await expect(region(page, FIRST)).toBeVisible();
  await hydrated(search(page));
  await search(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, FIRST)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "Pinot Gris")).toBeFocused();
  await expect(region(page, FIRST)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(region(page, "Pinot Gris Réserve")).toBeVisible();
  await expect(row(page, "Pinot Gris")).toBeFocused();
  await page.keyboard.press("End");
  await expect(row(page, LAST)).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await expect(search(page)).toBeFocused();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 560 }, hasTouch: true });

  test("is the list first, then the entry, and every way back leads to the same place", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const store = await addStore(page, member);
    // Enough to scroll through, in more than one part.
    sql(`INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT '${member.workspace.id}', '${store.base}', '${store.table.wines}', jsonb_build_object('${store.field.name}', 'Wein ' || n), 100 + n FROM generate_series(1, 120) n;`);
    const app = await addLager(page, store);
    await page.goto(winesOf(app));
    await expect(heading(page, "Weine")).toBeVisible();
    await expect(row(page, FIRST)).toBeVisible();
    const back = page.getByRole("button", { name: "Alle Weine" });
    await expect(back).toBeHidden();
    await expect(page.locator("[data-block]:visible")).toHaveCount(0);
    await hydrated(search(page));

    const leave = [
      () => back.click(),
      () => page.goBack(),
      () =>
        expect(async () => {
          await pull(back, { x: 100 }, { x: 30 });
          await expect(page.locator("[data-edge-arrow]")).toHaveAttribute(
            "data-ready",
            { timeout: 1_000 },
          );
        })
          .toPass()
          .then(() => lift(back)),
    ];
    const wine = row(page, "Wein 40$");
    // Not with scrollIntoViewIfNeeded: WebKit stays where it is for a row whose content it skips.
    await expect(async () => {
      await wine.evaluate((row) => row.scrollIntoView({ block: "center" }));
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    }).toPass();
    for (const go of leave) {
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
      const before = (await wine.boundingBox())!.y;
      await wine.click();
      await expect(region(page, "Wein 40")).toBeVisible();
      await expect(rows(page)).toHaveCount(0);
      await expect(back).toBeInViewport();
      await expect(back).toBeFocused();
      await go();
      await expect(wine).toBeFocused();
      await expect(back).toBeHidden();
      await expect(page).toHaveURL(winesOf(app));
      // Rows get their height when they come in sight, so not to the pixel.
      await expect
        .poll(async () => Math.abs((await wine.boundingBox())!.y - before))
        .toBeLessThan(45);
    }

    // The whole list comes as it is scrolled through.
    await expect(async () => {
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await expect(rows(page)).toHaveCount(125, { timeout: 1_000 });
    }).toPass();

    await wine.click();
    await reload(page);
    await expect(region(page, "Wein 40")).toBeVisible();
    await expect(
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).resolves.toBeLessThanOrEqual(0);
    await hydrated(back);
    await back.click();
    await expect(row(page, FIRST)).toBeAttached();
    await expect(page).toHaveURL(winesOf(app));
  });
});

test("saves a changed value at once and takes it back, in the list as in a view", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const store = await addStore(page, member);
  const { field } = store;
  const table = await store.addView("wines", "Bestandsliste", "table", {
    fields: [field.maker, field.stock],
    filter: {
      conditions: [{ fieldId: field.stock, comparison: "gt", values: [9] }],
    },
  });
  const sum = await store.addView("wines", "Flaschen", "chart", {
    chart: { kind: "number", value: { summary: "sum", fieldId: field.stock } },
  });
  const app = await store.addApp("Bestand", [
    {
      id: partId(),
      name: "Weine",
      kind: "list",
      tableId: store.table.wines,
      blocks: [
        { ...frame(0, 0, 6, 2), type: "field", fieldId: field.name },
        {
          ...{ ...frame(6, 0, 6, 2), type: "field" },
          ...{ fieldId: field.stock, editable: true },
        },
        { ...frame(0, 2, 12, 2), type: "view", viewId: sum },
      ],
    },
    free("Alle", "wine", [
      { ...frame(0, 0, 4, 2), type: "view", viewId: sum },
      {
        ...{ ...frame(0, 2, 12, 6), type: "view", viewId: table },
        editable: [field.stock],
      },
    ]),
  ]);
  // Whoever manages the base needs an access to change something in the app, too.
  await page.goto(app.path);
  await expect(region(page, FIRST)).toContainText("84");
  await expect(stock(page)).toHaveCount(0);
  await store.giveAccess(app, member.userId, "edit");
  await reload(page);

  await expect(region(page, "Flaschen")).toContainText("231");
  await expect(stock(page)).toHaveValue("84");
  await hydrated(stock(page));
  await stock(page).fill("80");
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  await stock(page).press("Enter");
  await expect(page.getByText("Vom Server bestätigt")).toBeVisible();
  // The other blocks of the page follow.
  await expect(region(page, "Flaschen")).toContainText("227");
  expect(await stockOf(store, FIRST)).toBe(80);
  await undo(page).click();
  await expect(page.getByText("ist wieder „84“.")).toBeVisible();
  await expect(stock(page)).toHaveValue("84");
  await expect(region(page, "Flaschen")).toContainText("231");
  expect(await stockOf(store, FIRST)).toBe(84);

  await pages(page).getByRole("link", { name: "Alle" }).click();
  await expect(heading(page, "Alle")).toBeVisible();
  const rowsOfView = page.getByRole("table", { name: "Bestandsliste" });
  const nebbiolo = rowsOfView.getByRole("button", { name: new RegExp(LAST) });
  await nebbiolo.click();
  const sheet = page.getByRole("dialog", { name: LAST });
  await expect(stock(sheet)).toHaveValue("10");
  await stock(sheet).fill("12");
  // Leaving is enough, also with the whole sheet.
  await page.getByRole("button", { name: "Schließen", exact: true }).click();
  await expect(
    rowsOfView.getByRole("row").filter({ hasText: LAST }),
  ).toContainText("12");
  await expect(region(page, "Flaschen")).toContainText("233");

  // Out of the view, which can not be taken back there.
  await nebbiolo.click();
  await stock(sheet).fill("3");
  await stock(sheet).press("Enter");
  await expect(sheet).toContainText(
    "Damit gehört der Eintrag nicht mehr zu „Bestandsliste“.",
  );
  await expect(undo(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(nebbiolo).toHaveCount(0);
  expect(await stockOf(store, LAST)).toBe(3);
});

test("shows what somebody else has changed, and lets the person choose", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  const grant = await store.giveAccess(app, colleague.userId, "edit");
  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  await other.goto(winesOf(app));
  await expect(stock(other)).toHaveValue("84");
  await hydrated(stock(other));
  await stock(other).fill("80");
  const { field } = store;
  // Another value of the entry is no conflict.
  await store.changeEntry("wines", FIRST, { [field.worth]: 1600 });
  await store.changeEntry("wines", FIRST, { [field.stock]: 90 });
  await stock(other).press("Enter");
  await expect(region(other, FIRST).getByRole("alert")).toContainText(
    "inzwischen geändert",
  );
  await expect(region(other, "Aktueller Stand")).toContainText("90");
  await expect(region(other, "Deine Eingabe")).toContainText("80");
  await expect(stock(other)).toHaveValue("80");
  expect(await stockOf(store, FIRST)).toBe(90);
  await other.getByRole("button", { name: "Deine Eingabe übernehmen" }).click();
  await expect(other.getByText("Vom Server bestätigt")).toBeVisible();
  expect(await stockOf(store, FIRST)).toBe(80);

  // Taking back leaves alone what came after it.
  await store.changeEntry("wines", FIRST, { [field.stock]: 70 });
  await undo(other).click();
  await expect(other.getByText("Es wurde nichts zurückgenommen")).toBeVisible();
  await expect(undo(other)).toHaveCount(0);
  await expect(stock(other)).toHaveValue("70");
  expect(await stockOf(store, FIRST)).toBe(70);

  // Only to look at from now on, then not at all: the input stays there to be copied.
  const access = `${store.at}/apps/${app.id}/access/${grant.id}`;
  const { version } = await send(page, "PATCH", access, {
    version: grant.version,
    level: "view",
  });
  await stock(other).fill("60");
  await stock(other).press("Enter");
  await expect(region(other, FIRST).getByRole("alert")).toContainText(
    "Das kannst du hier nicht mehr ändern.",
  );
  await expect(stock(other)).toHaveValue("60");
  await reload(other);
  const kept = other.getByRole("textbox", { name: "Bestand" });
  await expect(kept).toHaveValue("60");
  await expect(stock(other)).toHaveCount(0);
  await send(page, "DELETE", access, undefined, version);
  await reload(other);
  await expect(
    other.getByRole("heading", { name: "Nicht gefunden" }),
  ).toBeVisible();
  await expect(other.getByRole("textbox", { name: "Angabe" })).toHaveValue(
    "60",
  );
  expect(await stockOf(store, FIRST)).toBe(70);
  await context.close();
});

test("keeps the input while the connection is gone, and writes it once", async ({
  page,
  member,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  await store.giveAccess(app, member.userId, "edit");
  await page.goto(winesOf(app));
  await expect(stock(page)).toHaveValue("84");
  await hydrated(stock(page));
  const { version } = await store.readEntry("wines", FIRST);
  const keys: string[] = [];
  const entries = /\/api\/v1\/apps\/.*\/entries\/[^/]+$/;
  let isAnswered = false;
  await page.route(entries, async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") return route.fallback();
    keys.push(request.headers()["idempotency-key"]!);
    // At first the server has the change, and only its answer gets lost.
    const response = await route.fetch();
    if (isAnswered) await route.fulfill({ response });
    else await route.abort();
  });
  await stock(page).fill("80");
  await stock(page).press("Enter");
  await expect(region(page, FIRST).getByRole("alert")).toContainText(
    "Der Server hat nicht geantwortet",
  );
  await expect(page.getByText("Speichern fehlgeschlagen")).toBeVisible();
  await expect(stock(page)).toHaveValue("80");
  isAnswered = true;
  await page.getByRole("button", { name: "Erneut senden" }).click();
  await expect(page.getByText("Vom Server bestätigt")).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const after = await store.readEntry("wines", FIRST);
  expect(after.version).toBe(version + 1);
  expect(after.values[store.field.stock]).toBe(80);
  await undo(page).click();
  await expect(stock(page)).toHaveValue("84");
});

test("shows a guest the own orders alone, and only to read", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const { id: contact } = await send(
    page,
    "POST",
    `${store.at}/tables/${store.table.orders}/fields`,
    { name: "Ansprechperson", type: "person" },
  );
  for (const number of ["B-1039", "B-1045"]) {
    await store.changeEntry("orders", number, { [contact]: colleague.userId });
  }
  const { number, state } = store.field;
  const app = await store.addApp("Kundenportal", [
    {
      ...{ id: partId(), name: "Meine Bestellungen", kind: "list" },
      ...{ tableId: store.table.orders, own: [contact] },
      subtitleFieldId: state,
      blocks: [
        { ...frame(0, 0, 6, 2), type: "field", fieldId: number, large: true },
        {
          ...{ ...frame(6, 0, 6, 2), type: "field", fieldId: state },
          editable: true,
        },
      ],
    },
  ]);
  await store.giveAccess(app, colleague.userId, "view");
  colleague.becomeGuest();
  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 768, height: 1024 },
  });
  await colleague.signIn(context);
  const guest = await context.newPage();
  await guest.goto(app.path);
  const list = guest.getByRole("list", { name: "Meine Bestellungen" });
  await expect(list.getByRole("button")).toHaveText([
    /B-1039\s*Bezahlt/,
    /B-1045\s*Versendet/,
  ]);
  // Beside each other on a tablet as well, with the columns of the entry.
  const details = region(guest, "B-1039");
  await expect(details.getByRole("definition")).toHaveText([
    "B-1039",
    "Bezahlt",
  ]);
  const [first, second] = await details
    .locator("[data-block]")
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top));
  expect(first).toBe(second);
  await expect(guest.getByRole("combobox")).toHaveCount(0);

  const rival = await store.readEntry("orders", "B-1040");
  await goTo(guest, `${app.path}?eintrag=${rival.id}`);
  await expect(
    guest.getByText("Diesen Eintrag gibt es hier nicht"),
  ).toBeVisible();
  await expect(guest.getByText("B-1040")).toHaveCount(0);
  const search = guest.getByRole("searchbox");
  await hydrated(search);
  await search.fill("B-1040");
  await expect(guest.getByText("Nichts gefunden.")).toBeVisible();
  await context.close();
});

test("moves a card to another column with the mouse, and back", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const store = await addStore(page, member);
  const { state } = store.field;
  const board = await store.addView("orders", "Nach Status", "board", {
    fields: [],
    group: { fieldId: state },
  });
  const app = await store.addApp("Bestellungen", [
    free("Heute", "square-kanban", [
      {
        ...{ ...frame(0, 0, 12, 10), type: "view", viewId: board },
        editable: [state],
      },
    ]),
  ]);
  await store.giveAccess(app, member.userId, "edit");
  await page.goto(app.path);
  const paid = region(page, /^Bezahlt\s*\d$/);
  const shipped = region(page, /^Versendet\s*\d$/);
  const card = paid.getByRole("listitem").filter({ hasText: "B-1039" });
  await expect(card).toBeVisible();
  await hydrated(card.getByRole("button"));
  await card.hover();
  const from = (await card.locator("[data-drag-handle]").boundingBox())!;
  const to = (await shipped.boundingBox())!;
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + 44, { steps: 8 });
  await page.mouse.move(to.x + 40, to.y + 40, { steps: 2 });
  await page.mouse.up();
  await expect(shipped.getByRole("listitem")).toHaveText([/B-1039/, /B-1045/]);
  await expect(paid.getByRole("listitem")).toHaveText([/B-1040/]);
  await undo(page).click();
  await expect(paid.getByRole("listitem")).toHaveText([/B-1039/, /B-1040/]);

  // The same without dragging.
  await card.getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: "B-1039" });
  await chooseOption(
    sheet.getByRole("combobox", { name: "Status" }),
    "Versendet",
  );
  await expect(sheet.getByText("Vom Server bestätigt")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shipped.getByRole("listitem")).toHaveText([/B-1039/, /B-1045/]);
});
