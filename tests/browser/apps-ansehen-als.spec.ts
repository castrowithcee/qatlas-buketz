import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import { addLager, addStore, heading, pages, region, send } from "./apps";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

const FIRST = "Riesling vom Kalkstein";
const OWN = "Eigene Sicht";

const chooser = (page: Page) =>
  page.getByRole("button", { name: /^Ansehen als/ });
const note = (page: Page) =>
  page.getByRole("complementary", { name: "Ansehen als" });
const stop = (page: Page) => note(page).getByRole("link", { name: "Beenden" });
const row = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Weine", exact: true })
    .getByRole("button", { name: new RegExp(`^${name}`) });
const inputs = (within: Page | Locator) =>
  within.locator(
    "main :is(input:not([type=search]), textarea, select, [contenteditable=true])",
  );
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

async function choose(page: Page, name: string) {
  await hydrated(chooser(page));
  await chooser(page).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

for (const width of [1280, 375]) {
  test(`sees the app with the eyes of a person at a width of ${width}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await member.signIn();
    const store = await addStore(page, member);
    const app = await addLager(page, store);
    const [today, wines] = app.pages as { id: string }[];
    const wine = `${app.path}/${wines!.id}`;
    // Nobody to choose yet.
    await page.goto(app.path);
    await expect(heading(page, "Heute")).toBeVisible();
    await expect(chooser(page)).toHaveCount(0);
    await store.giveAccess(app, colleague.userId, "edit");
    const entry = await store.readEntry("wines", FIRST);

    await goTo(page, wine);
    await expect(heading(page, "Weine")).toBeVisible();
    await expect(chooser(page)).toHaveText(new RegExp(`${OWN}$`));
    await expect(note(page)).toHaveCount(0);
    await choose(page, colleague.name);

    // The same page, with an address of its own.
    const theirs = `${app.inWorkspace}/ansehen-als/${colleague.userId}`;
    await expect(page).toHaveURL(`${theirs}/${wines!.id}`);
    await expect(chooser(page)).toHaveText(new RegExp(`${colleague.name}$`));
    await expect(note(page)).toContainText(
      `Du siehst die App mit den Augen von ${colleague.name}. Ändern kannst du hier nichts.`,
    );
    await expect(note(page)).toBeInViewport();
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // What the person could change is told, and there is nothing to change it with.
    await goTo(page, `${theirs}/${wines!.id}?eintrag=${entry.id}`);
    const details = region(page, FIRST);
    await expect(details).toContainText("84");
    await expect(
      details.getByText(`Für ${colleague.name} änderbar`),
    ).toHaveCount(1);
    await expect(inputs(page)).toHaveCount(0);

    await pages(page)
      .getByRole("link", { name: "Sortiment", exact: true })
      .click();
    await expect(heading(page, "Sortiment")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${theirs}/[^/]+$`));
    await expect(region(page, "Bestandsliste")).toContainText(FIRST);
    await expect(note(page)).toBeInViewport();
    await reload(page);
    await expect(heading(page, "Sortiment")).toBeVisible();
    await expect(chooser(page)).toHaveText(new RegExp(`${colleague.name}$`));
    await expect(region(page, "Bestandsliste")).toContainText(FIRST);
    await expect(inputs(page)).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // Back to the own sight on the same page, by the note and by the choice.
    await stop(page).click();
    await expect(note(page)).toHaveCount(0);
    await expect(heading(page, "Sortiment")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${app.path}/[^/]+$`));
    await goTo(page, `${wine}?eintrag=${entry.id}`);
    await expect(
      region(page, FIRST).getByRole("spinbutton", { name: "Bestand" }),
    ).toHaveCount(0);
    await choose(page, colleague.name);
    await expect(note(page)).toBeVisible();
    await expect(chooser(page)).toHaveText(new RegExp(`${colleague.name}$`));
    await choose(page, OWN);
    await expect(note(page)).toHaveCount(0);

    // Whoever leaves the app and comes back sees it as oneself.
    await goTo(page, `${theirs}/${today!.id}`);
    await expect(note(page)).toBeVisible();
    await page.getByRole("link", { name: "App verlassen" }).click();
    await expect(page).toHaveURL(/\/bases\/[^/]+\/apps$/);
    await page.getByRole("link", { name: /^Lager/ }).click();
    await expect(heading(page, "Heute")).toBeVisible();
    await expect(note(page)).toHaveCount(0);

    expect((await store.readEntry("wines", FIRST)).version).toBe(entry.version);
  });
}

test("goes from one person to another, and leaves what was done before alone", async ({
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const image = await (await page.request.get("/icon/192")).body();
  const file = await send(
    page,
    "POST",
    `${store.at}/files?name=etikett.png`,
    image,
  );
  await filesScanned(member.workspace.id);
  await store.changeEntry("wines", FIRST, { [store.field.label]: [file.id] });
  const app = await addLager(page, store);
  const wines = app.pages[1]!.id;
  const third = `Dritte ${randomUUID().slice(0, 8)}`;
  const thirdId = randomUUID();
  sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${thirdId}', '${third}', '${thirdId}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${member.workspace.id}', '${thirdId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'));`);
  try {
    await store.giveAccess(app, member.userId, "edit");
    await store.giveAccess(app, colleague.userId, "edit");
    await store.giveAccess(app, thirdId, "view");
    const entry = await store.readEntry("wines", FIRST);
    await page.goto(`${app.path}/${wines}?eintrag=${entry.id}`);
    const details = region(page, FIRST);
    const stock = details.getByRole("spinbutton", { name: "Bestand" });
    await expect(stock).toHaveValue("84");
    await hydrated(stock);
    await stock.fill("80");
    await stock.press("Enter");
    const undo = page.getByRole("button", { name: "Rückgängig" }).first();
    await expect(undo).toBeVisible();
    const changed = await store.readEntry("wines", FIRST);
    expect(changed.values[store.field.stock]).toBe(80);

    // The change can still be taken back, but not from here.
    await choose(page, colleague.name);
    await expect(note(page)).toContainText(colleague.name);
    await expect(undo).toHaveCount(0);
    await row(page, FIRST).click();
    const mark = details.getByText(`Für ${colleague.name} änderbar`);
    await expect(mark).toBeVisible();
    await expect(details).toContainText("80");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(inputs(page)).toHaveCount(0);

    // A file has the policy of its own answer and not that of a page.
    const label = details.getByRole("img", { name: "Etikett: etikett.png" });
    await expect(label).toBeVisible();
    const source = await label.getAttribute("src");
    expect(source).toContain(`/ansehen-als/${colleague.userId}/daten/`);
    const answer = await page.request.get(source!);
    expect(answer.status()).toBe(200);
    expect(answer.headers()["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'; sandbox",
    );

    // Nothing of the first one stays for the other, who only reads.
    await choose(page, third);
    await expect(page).toHaveURL(
      `${app.inWorkspace}/ansehen-als/${thirdId}/${wines}`,
    );
    await expect(note(page)).toContainText(third);
    await expect(note(page)).not.toContainText(colleague.name);
    await row(page, FIRST).click();
    await expect(details).toContainText("80");
    await expect(page.getByText(/änderbar$/)).toHaveCount(0);
    const next = await details
      .getByRole("img", { name: "Etikett: etikett.png" })
      .getAttribute("src");
    expect(next).toContain(`/ansehen-als/${thirdId}/daten/`);

    expect((await store.readEntry("wines", FIRST)).version).toBe(
      changed.version,
    );
  } finally {
    sql(`DELETE FROM app.auth_user WHERE id = '${thirdId}';`);
  }
});

test("ends with the access of the person, and shows the way back", async ({
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  const grant = await store.giveAccess(app, colleague.userId, "view");
  const theirs = `${app.inWorkspace}/ansehen-als/${colleague.userId}`;
  await page.goto(theirs);
  await expect(heading(page, "Heute")).toBeVisible();
  await expect(region(page, "Wert im Lager")).toContainText("6.620");
  const path = `${store.at}/apps/${app.id}/access/${grant.id}`;
  await send(page, "DELETE", path, undefined, grant.version);

  const ended = page.getByRole("heading", { name: "Nicht gefunden" });
  // The page itself says so with the next answer that it does not get.
  await pages(page)
    .getByRole("link", { name: "Sortiment", exact: true })
    .click();
  await expect(ended).toBeVisible();
  await expect(
    page.getByText("Mit den Augen dieser Person kannst du die App nicht mehr"),
  ).toBeVisible();
  await page.getByRole("link", { name: "Zur eigenen Sicht" }).click();
  await expect(heading(page, "Heute")).toBeVisible();
  await expect(chooser(page)).toHaveCount(0);
});

test("is not there for whoever only uses the app", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  await store.giveAccess(app, colleague.userId, "edit");
  const third = `Dritte ${randomUUID().slice(0, 8)}`;
  const thirdId = randomUUID();
  sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${thirdId}', '${third}', '${thirdId}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${member.workspace.id}', '${thirdId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'member'));`);
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await store.giveAccess(app, thirdId, "view");
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(app.path);
    await expect(heading(other, "Heute")).toBeVisible();
    await expect(chooser(other)).toHaveCount(0);
    const html = await (await context.request.get(app.path)).text();
    for (const word of ["Ansehen als", third]) expect(html).not.toContain(word);
    await goTo(other, `${app.inWorkspace}/ansehen-als/${thirdId}`);
    await expect(
      other.getByRole("heading", { name: "Nicht gefunden" }),
    ).toBeVisible();
    await expect(other.locator("body")).not.toContainText(third);
  } finally {
    await context.close();
    sql(`DELETE FROM app.auth_user WHERE id = '${thirdId}';`);
  }
});
