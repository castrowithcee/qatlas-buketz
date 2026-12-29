import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { addBoard, canvas, countOf, draw, elementsOf, replace } from "./board";
import {
  expect,
  goTo,
  hydrated,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";
import { saveMark } from "./save-mark";

const NAME = "Workshop";
const ENDED = "Dieser Link öffnet kein Board";

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const manages = ({ project, userId }: Member) =>
  sql(
    `UPDATE app.project_member SET role_id = ${role("project_manager")} WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );

const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: `„${NAME}“ teilen`, exact: true });

/** Makes a link in the open sheet and returns its address. */
async function makeLink(page: Page, kind: "Ansehen" | "Mitzeichnen") {
  const sheet = sheetOf(page);
  const create = sheet.getByRole("button", { name: "Link anlegen" });
  await expect(create).toBeVisible();
  await sheet.getByRole("radio", { name: kind }).check();
  await create.click();
  const made = sheet.getByRole("region", { name: "Neuer Link", exact: true });
  await expect(made).toContainText("nicht mehr abrufen");
  await expect(
    made.getByRole("button", { name: "Link für Gäste kopieren" }),
  ).toBeFocused();
  return /\S+\/g\/[0-9a-f-]{36}#[\w-]{43}/.exec(await made.innerText())![0];
}

/** Opens the board of the project with its sheet "Teilen". */
async function openSheet(page: Page, { project }: Member, id: string) {
  await page.goto(`${project.path}/boards/${id}`);
  await expect(canvas(page, NAME)).toBeVisible();
  const menu = page.getByRole("button", { name: `Aktionen für ${NAME}` });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "Teilen", exact: true }).click();
  await expect(sheetOf(page)).toBeVisible();
}

/** Somebody without an account, who is told what the browser does behind the page. */
async function visitor(browser: Browser, options: BrowserContextOptions = {}) {
  const context = await browser.newContext({ baseURL: baseUrl, ...options });
  const page = await context.newPage();
  const requests: URL[] = [];
  const refused: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url())));
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) {
      refused.push(message.text());
    }
  });
  return { context, page, requests, refused };
}

async function join(page: Page, address: string, name: string) {
  await page.goto(address);
  const field = page.getByLabel("Dein Name");
  await expect(field).toBeFocused();
  await field.fill(name);
  await field.press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: NAME }),
  ).toBeVisible();
}
const isOut = (page: Page) =>
  expect(page.getByRole("heading", { level: 1, name: ENDED })).toBeVisible();

test("somebody without an account draws until the link ends", async ({
  page,
  member,
  browser,
}) => {
  manages(member);
  await member.signIn();
  const id = await addBoard(page, member, NAME);
  const link = `${baseUrl}${member.project.path}`;
  await replace(page, id, [
    { id: "box", type: "rectangle", x: 0, y: 0, width: 90, height: 60, link },
  ]);
  await openSheet(page, member, id);
  const address = await makeLink(page, "Mitzeichnen");
  await sheetOf(page).getByRole("button", { name: "Fertig" }).click();
  const mark = page.getByRole("button", {
    name: "1 Link für Gäste, Teilen öffnen",
  });
  await expect(mark).toBeVisible();

  const { context, page: theirs, requests, refused } = await visitor(browser);
  try {
    await theirs.goto(address);
    const field = theirs.getByLabel("Dein Name");
    await expect(field).toBeFocused();
    // The secret does not stay where others look over the shoulder.
    await expect(theirs).toHaveURL(address.split("#")[0]!);
    await field.press("Enter");
    await expect(theirs.getByText(/^Gib einen Namen ein/)).toBeVisible();
    // The name of the member proves nothing.
    await field.fill("Browser");
    await field.press("Enter");
    await draw(theirs, 400, 200, NAME);
    await countOf(page, id).toBe(2);
    expect(
      (await elementsOf(page, id)).find((it) => it.id === "box")!.link,
    ).toBe(link);

    await page.getByText("Auch hier: 1").click();
    const present = page.getByRole("list", { name: "Auch auf diesem Board" });
    await expect(present.getByText("Gast", { exact: true })).toBeVisible();
    await expect(present.getByText("Browser", { exact: true })).toBeVisible();

    await reload(theirs);
    await expect(canvas(theirs, NAME)).toBeVisible();
    await expect(saveMark(theirs)).toBeAttached();
    await expect(theirs).toHaveURL(address.split("#")[0]!);
    expect(await theirs.content()).not.toContain(member.workspace.id);
    await expect(theirs.locator('a[href^="/"]')).toHaveCount(0);

    // It works at once, without loading the page.
    await mark.click();
    const sheet = sheetOf(page);
    await sheet.getByRole("button", { name: /^Ändern/ }).click();
    const row = sheet.getByRole("list", { name: "Links für Gäste" });
    await row.getByRole("radio", { name: "Ansehen" }).check();
    await row.getByRole("button", { name: "Speichern" }).click();
    await expect(theirs.getByText("Nur ansehen")).toBeVisible();
    await draw(theirs, 400, 400, NAME);
    // Another change that arrives shows that the attempt had its time.
    await page.request.post(`/api/v1/boards/${id}/elements`, {
      headers: { Origin: baseUrl, "Idempotency-Key": crypto.randomUUID() },
      data: { change: [{ id: "box", backgroundColor: "#ffc9c9" }] },
    });
    await countOf(page, id).toBe(2);

    await sheet.getByRole("button", { name: /^Beenden/ }).click();
    await page
      .getByRole("dialog", { name: "Link beenden?" })
      .getByRole("button", { name: "Link beenden" })
      .click();
    await isOut(theirs);
    await expect(theirs.locator("canvas")).toHaveCount(0);
    await expect(sheet.getByRole("list")).toHaveCount(0);

    expect(
      await theirs.evaluate(async () => ({
        local: localStorage.length,
        session: sessionStorage.length,
        databases: (await indexedDB.databases()).length,
        // Not every browser has these two at an address without TLS.
        caches: (await globalThis.caches?.keys())?.length ?? 0,
        workers:
          (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
      })),
    ).toEqual({ local: 0, session: 0, databases: 0, caches: 0, workers: 0 });
    const { host } = new URL(baseUrl);
    const asked = requests.filter(({ protocol }) => /^http/.test(protocol));
    expect(asked.filter((url) => url.host !== host).map(String)).toEqual([]);
    expect(
      asked
        .map(({ pathname }) => pathname)
        .filter((path) => /^\/(api|workspaces|anmelden)/.test(path)),
    ).toEqual([]);
    expect(refused).toEqual([]);
  } finally {
    await context.close();
  }
});

test("an owner sees every link and switches guests off", async ({
  page,
  member,
  browser,
}) => {
  const { userId, workspace } = member;
  // With a second factor, for the switch of the workspace.
  sql(`UPDATE app.workspace_member SET role_id = ${role("owner")} WHERE workspace_id = '${workspace.id}' AND user_id = '${userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';`);
  await member.signIn();
  const id = await addBoard(page, member, NAME);
  await openSheet(page, member, id);
  const address = await makeLink(page, "Ansehen");
  const { context, page: theirs } = await visitor(browser);
  try {
    await join(theirs, address, "Nora");
    await expect(theirs.getByText("Nur ansehen")).toBeVisible();

    await goTo(page, `/workspaces/${workspace.id}/einstellungen/freigaben`);
    const guests = page.getByRole("region", { name: "Boards mit Gästen" });
    await expect(guests.getByRole("listitem")).toContainText(
      `${NAME}Board in ${member.project.name}Ansehen bis`,
    );
    const allow = guests.getByRole("switch", {
      name: "Links für Gäste erlauben",
    });
    await hydrated(allow);
    await allow.press("Enter");
    await page.getByRole("button", { name: "Abschalten", exact: true }).click();
    await expect(allow).toHaveAttribute("aria-checked", "false");
    await isOut(theirs);

    // The link has only rested, and this tab still knows it.
    await allow.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("1 Link lässt dann");
    await page.getByRole("button", { name: "Erlauben", exact: true }).click();
    await expect(allow).toHaveAttribute("aria-checked", "true");
    await theirs.getByRole("button", { name: "Noch einmal beitreten" }).click();
    const field = theirs.getByLabel("Dein Name");
    await expect(field).toHaveValue("Nora");
    await field.press("Enter");
    await expect(canvas(theirs, NAME)).toBeVisible();
  } finally {
    await context.close();
  }
});

test.describe("on a phone", () => {
  const phone = { viewport: { width: 375, height: 740 }, hasTouch: true };
  test.use(phone);
  const isNarrow = (page: Page) =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);

  test("a board is shared and drawn on by a guest", async ({
    page,
    member,
    browser,
  }) => {
    manages(member);
    await member.signIn();
    const id = await addBoard(page, member, NAME);
    await openSheet(page, member, id);
    const address = await makeLink(page, "Mitzeichnen");
    await isNarrow(page);
    const { context, page: theirs } = await visitor(browser, phone);
    try {
      await join(theirs, address, "Nora");
      await isNarrow(theirs);
      await draw(theirs, 80, 300, NAME);
      await countOf(page, id).toBe(1);
      const menu = theirs.getByRole("button", { name: /^Aktionen für/ });
      await menu.tap();
      await expect(theirs.getByText("Du bist Gast ‚Nora‘")).toBeVisible();
      await theirs.getByRole("menuitem", { name: "Board verlassen" }).tap();
      await expect(
        theirs.getByRole("heading", { name: "Du hast das Board verlassen" }),
      ).toBeVisible();
      await reload(theirs);
      await isOut(theirs);
    } finally {
      await context.close();
    }
  });
});
