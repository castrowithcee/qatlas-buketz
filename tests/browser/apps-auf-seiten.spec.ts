import { randomBytes } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { addLager, addStore, pages, send } from "./apps";
import { expect, goTo, reload, sql, test, type Member } from "./fixtures";
import { saveMark } from "./save-mark";

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const block = (page: Page) =>
  page.getByRole("group", { name: "App: Lager", exact: true });
const tab = (page: Page, name: string) =>
  block(page)
    .getByRole("navigation", { name: "Seiten der App" })
    .getByRole("button", { name });
const wine = (page: Page, name: string) =>
  block(page)
    .getByRole("list", { name: "Weine", exact: true })
    .getByRole("button", { name: new RegExp(`^${name}`) });
const confirmed = (page: Page) => expect(saveMark(page)).toBeAttached();
const fits = (page: Page, width: number) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);

async function addPage(
  page: Page,
  { project, workspace }: Member,
  content: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const { id } = await send(page, "POST", `projects/${project.id}/pages`, {
    ...{ title: "Mit App", type, content },
  });
  return { id, path: `${project.path}/dokumentation/${id}` };
}

/** Every control in sight that a finger is to hit. */
async function touchTargets(within: Locator) {
  const controls = within.locator("button:visible, a:visible, input:visible");
  for (const control of await controls.all()) {
    const { height } = (await control.boundingBox())!;
    const said = await control.evaluate((node) => node.outerHTML.slice(0, 200));
    expect(height, said).toBeGreaterThanOrEqual(43.5);
  }
}

test("embeds an app with the keyboard and begins it with the page that is chosen", async ({
  page,
  member,
  colleague,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  await store.giveAccess(app, member.userId, "edit");
  const { path } = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await field(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/app");
  await expect(
    page.getByRole("option", { name: "App", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "App einbetten" });
  await expect(
    sheet.getByRole("searchbox", { name: "App suchen" }),
  ).toBeFocused();
  await page.keyboard.type("lag");
  await expect(sheet.getByText("1 App", { exact: true })).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(tab(page, "Heute")).toHaveAttribute("aria-current", "page");
  await expect(block(page)).toContainText("Ansprechpartnerin im Lager: Jana");

  // Another page of the app is only looked at, the address stays that of the page around it.
  await tab(page, "Weine").focus();
  await page.keyboard.press("Enter");
  await expect(wine(page, "Riesling vom Kalkstein")).toBeVisible();
  await expect(page).toHaveURL(new URL(path, baseUrl).href);
  await reload(page);
  await expect(tab(page, "Heute")).toHaveAttribute("aria-current", "page");

  await block(page)
    .getByRole("button", { name: "App „Lager“ auf dieser Seite" })
    .click();
  await page
    .locator("[popover]:popover-open")
    .getByRole("menuitemradio", { name: "Weine" })
    .click();
  await expect(tab(page, "Weine")).toHaveAttribute("aria-current", "page");
  await confirmed(page);
  await reload(page);
  await expect(tab(page, "Weine")).toHaveAttribute("aria-current", "page");

  // What is entered goes into the base and not into the text around the block.
  await wine(page, "Pinot Gris").click();
  await expect(page).toHaveURL(new URL(path, baseUrl).href);
  const stock = block(page).getByRole("spinbutton", { name: "Bestand" });
  await expect(stock).toHaveValue("36");
  await stock.fill("30");
  await stock.press("Enter");
  await expect
    .poll(
      async () =>
        (await store.readEntry("wines", "Pinot Gris Réserve")).values[
          store.field.stock
        ],
    )
    .toBe(30);
  await expect(field(page).getByText("Anfang.")).toBeVisible();
  await expect(block(page)).toHaveCount(1);

  const open = block(page).getByRole("link", { name: "App „Lager“ öffnen" });
  await expect(open).toHaveAttribute("href", `${app.path}/${app.pages[1]!.id}`);

  // Whoever may not open the app learns that there is a block, and nothing else.
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const theirs = await context.newPage();
    const asked: string[] = [];
    theirs.on("request", (request) => asked.push(request.url()));
    await theirs.goto(path);
    await expect(field(theirs).getByText("Anfang.")).toBeVisible();
    await expect(theirs.getByText("App: Keine Berechtigung")).toBeVisible();
    await expect(theirs.locator("body")).not.toContainText("Lager");
    expect(asked.filter((url) => url.includes(app.id))).toEqual([]);

    // With an access to the app alone it is there, and gone again without.
    const { id: grant, version } = await store.giveAccess(
      app,
      colleague.userId,
      "view",
    );
    await goTo(theirs, path);
    await expect(wine(theirs, "Riesling vom Kalkstein")).toBeVisible();
    await send(
      page,
      "DELETE",
      `${store.at}/apps/${app.id}/access/${grant}`,
      undefined,
      version,
    );
    await goTo(theirs, path);
    await expect(theirs.getByText("App: Keine Berechtigung")).toBeVisible();
    await expect(theirs.locator("body")).not.toContainText("Lager");
  } finally {
    await context.close();
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true });

  test("fits, loads only once it comes near and keeps the entry in its block", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const app = await addLager(page, await addStore(page, member));
    const { path } = await addPage(
      page,
      member,
      `${"Ein Absatz.\n\n".repeat(60)}::app[x]{app="${app.id}" start="${app.pages[1]!.id}"}\n\nDanach.`,
    );
    let loaded = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/einbettung")) loaded++;
    });
    await page.goto(path);
    await expect(block(page)).toBeAttached();
    await confirmed(page);
    expect(loaded).toBe(0);
    await block(page).scrollIntoViewIfNeeded();
    await expect(wine(page, "Riesling vom Kalkstein")).toBeVisible();
    await fits(page, 375);
    await touchTargets(block(page));

    await wine(page, "Riesling vom Kalkstein").click();
    const back = block(page).getByRole("button", { name: "Alle Weine" });
    await expect(back).toBeVisible();
    await fits(page, 375);
    await expect(page).toHaveURL(new URL(path, baseUrl).href);
    await back.click();
    await expect(wine(page, "Riesling vom Kalkstein")).toBeInViewport();
    for (const name of ["Heute", "Sortiment", "Bestellungen"]) {
      await tab(page, name).click();
      await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
      await fits(page, 375);
    }
  });
});

test("shows nothing of an app on a public page", async ({
  page,
  member,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const app = await addLager(page, await addStore(page, member));
  const { id, path } = await addPage(
    page,
    member,
    `Davor.\n\n::app[x]{app="${app.id}" start="${app.pages[1]!.id}"}`,
  );
  await page.goto(path);
  await expect(wine(page, "Riesling vom Kalkstein")).toBeVisible();
  const token = randomBytes(24).toString("base64url");
  sql(`INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token)
VALUES (gen_random_uuid(), '${member.workspace.id}', '${member.project.id}', '${id}', '${token}');`);

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    const theirs = await context.newPage();
    const content = theirs.getByRole("article");
    // The worker takes a moment to follow.
    await expect(async () => {
      await theirs.goto(`/s/${token}`);
      await expect(content).toContainText("Davor.", { timeout: 1_000 });
    }).toPass();
    // Whoever is signed in sees the same there.
    for (const reader of [theirs, page]) {
      await goTo(reader, `/s/${token}`);
      await expect(reader.getByRole("article")).toContainText(
        "Nicht öffentlich",
      );
      await expect(pages(reader)).toHaveCount(0);
      const html = await reader.content();
      for (const word of ["Lager", app.id, app.pages[1]!.id]) {
        expect(html).not.toContain(word);
      }
    }
  } finally {
    await context.close();
  }
});
