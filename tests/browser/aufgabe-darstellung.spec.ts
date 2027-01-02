import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";

const FILTER = "?blockiert=nein";

type Shape = "side" | "popup" | "whole" | "sheet";

const taskOf = (page: Page) =>
  page.getByRole("dialog", { name: "Aufgabe", exact: true });
/** The text of the task, once it can be written in. */
async function description(root: Locator) {
  const field = root.getByRole("textbox", {
    name: "Beschreibung",
    exact: true,
  });
  await expect(field).toHaveAttribute("contenteditable", "true");
  return field;
}
const isShownAs = (page: Page, shape: Shape) =>
  expect(taskOf(page)).toHaveAttribute("data-open-as", shape);
const scrolled = (page: Page) => page.evaluate(() => window.scrollY);

/** As if the account had chosen it before. */
const prefer = (userId: string, shape: Shape) =>
  sql(
    `INSERT INTO app.account_open_as (account_id, open_as) VALUES ('${userId}', '${shape}');`,
  );

async function choose(root: Locator, name: string) {
  const button = root.getByRole("button", { name: "Öffnen als", exact: true });
  await hydrated(button);
  await button.click();
  await root.page().getByRole("menuitemradio", { name, exact: true }).click();
}

async function openFrom(page: Page, path: string, title: string) {
  await page.goto(path);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  await expect(taskOf(page)).toBeVisible();
}

test("changes how a task is shown in the middle of writing, on every device", async ({
  page,
  member,
}) => {
  const title = `Schreiben ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await openFrom(page, `${member.project.path}${FILTER}`, title);
  await isShownAs(page, "side");
  const field = await description(taskOf(page));
  await field.focus();
  await page.keyboard.type("Anfang Ende");
  for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowLeft");
  await field.evaluate((node) => Object.assign(node, { isFirst: true }));
  const entries = await page.evaluate(() => window.history.length);

  for (const [name, shape, word] of [
    ["Pop-up", "popup", "zwei "],
    ["Vollseite", "whole", "drei "],
    ["Seitenleiste", "side", "vier "],
    ["Pop-up", "popup", "fünf "],
  ] as const) {
    await choose(taskOf(page), name);
    await isShownAs(page, shape);
    await field.focus();
    await page.keyboard.type(word);
    await expect(field).toContainText(word);
  }
  await expect(field).toHaveText("Anfang zwei drei vier fünf Ende");
  expect(
    await field.evaluate((node) => "isFirst" in node),
    "the same editor",
  ).toBe(true);
  expect(await page.evaluate(() => window.history.length)).toBe(entries);

  await page.goBack();
  await expect(taskOf(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`\\${FILTER}$`));

  const other = await openBeside(page, member.project.path);
  const link = other.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  await isShownAs(other, "popup");
});

for (const [view, query] of [
  ["the list", "?gruppe=status"],
  ["the board", "?darstellung=kanban"],
  ["the table", "?darstellung=tabelle"],
  ["the calendar", "?darstellung=kalender&monat=2031-03"],
  ["the chart", "?darstellung=gantt&gruppe=keine"],
  ["the own tasks", null],
] as const) {
  test(`stays as it is when the open task is chosen again in ${view}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const run = member.workspace.name;
    const first = `Erste ${run}`;
    const second = `Zweite ${run}`;
    const addresses = [first, second].map((title) =>
      member.addTask(title, { own: true }),
    );
    sql(
      `UPDATE app.task SET deadline_date = '2031-03-04' WHERE workspace_id = '${member.workspace.id}';`,
    );
    await member.signIn();
    const path = query
      ? member.project.path + query
      : `/workspaces/${member.workspace.id}/aufgaben?gruppe=status`;
    const main = page.getByRole("main");
    const link = (title: string) =>
      main.getByRole("link", { name: title }).first();
    await page.goto(path);
    await hydrated(link(first));
    await link(first).click();
    await expect(
      taskOf(page).getByRole("heading", { name: first }),
    ).toBeVisible();
    await expect(page).toHaveURL(baseUrl + addresses[0]);
    const comment = taskOf(page).getByRole("textbox", {
      name: "Neuer Kommentar",
    });
    await expect(comment).toHaveAttribute("contenteditable", "true");
    await comment.fill("Halb fertig");
    const entries = await page.evaluate(() => window.history.length);

    await link(first).click();
    // Long enough for an answer that would empty the view.
    await page.waitForTimeout(1_000);
    await expect(link(first)).toBeVisible();
    await expect(link(second)).toBeVisible();
    await expect(comment).toHaveText("Halb fertig");
    await expect(page).toHaveURL(baseUrl + addresses[0]);

    if (view === "the calendar") {
      // The menu of a day opens tasks as well, without a link.
      await main.getByRole("button", { name: /^Dienstag, 4\. März/ }).click();
      await page.getByRole("menuitem", { name: first }).click();
      await page.waitForTimeout(1_000);
      await expect(link(first)).toBeVisible();
      await expect(comment).toHaveText("Halb fertig");
    }

    await link(second).click();
    await expect(
      taskOf(page).getByRole("heading", { name: second }),
    ).toBeVisible();
    await expect(page).toHaveURL(baseUrl + addresses[1]);
    await expect(link(first)).toBeVisible();
    expect(await page.evaluate(() => window.history.length)).toBe(entries);

    await taskOf(page)
      .getByRole("button", { name: "Schließen", exact: true })
      .click();
    await expect(taskOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(baseUrl + path);
    await expect(link(first)).toBeVisible();
    await page.goForward();
    await expect(taskOf(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(baseUrl + path);
    await expect(link(first)).toBeVisible();
  });
}

test("opens as a pop-up that leaves the view at its place", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  const titles = Array.from(
    { length: 15 },
    (_, n) => `Nummer ${n + 1} von ${member.workspace.name}`,
  );
  for (const title of titles) member.addTask(title);
  prefer(member.userId, "popup");
  await member.signIn();
  await page.goto(`${member.project.path}${FILTER}`);
  const links = page.getByRole("link", { name: /^Nummer \d+ von / });
  await expect(links).toHaveCount(titles.length);
  const last = links.last();
  await hydrated(last);
  await last.scrollIntoViewIfNeeded();
  const place = await scrolled(page);
  expect(place).toBeGreaterThan(0);

  const popup = taskOf(page);
  /** The sheet is there before the address. */
  const isOpen = async () => {
    await expect(popup).toBeVisible();
    await expect(page).toHaveURL(/\/aufgaben\/[0-9a-f-]{36}$/);
  };
  const isBack = async () => {
    await expect(popup).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`\\${FILTER}$`));
    await expect.poll(() => scrolled(page)).toBe(place);
    await expect(last).toBeFocused();
  };
  await last.focus();
  await page.keyboard.press("Enter");
  await isShownAs(page, "popup");
  await isOpen();
  await expect(popup).toBeFocused();
  await page.keyboard.press("Tab");
  expect(
    await popup.evaluate((node) => node.contains(document.activeElement)),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await isBack();

  await page.keyboard.press("Enter");
  await isOpen();
  await page.goBack();
  await isBack();

  await page.keyboard.press("Enter");
  await isOpen();
  await page.mouse.click(4, 210);
  await isBack();
});

test("opens as a whole page in the place of the view and gives it back", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  const titles = Array.from(
    { length: 15 },
    (_, n) => `Nummer ${n + 1} von ${member.workspace.name}`,
  );
  for (const title of titles) member.addTask(title);
  prefer(member.userId, "whole");
  await member.signIn();
  await page.goto(`${member.project.path}${FILTER}`);
  const links = page.getByRole("link", { name: /^Nummer \d+ von / });
  await expect(links).toHaveCount(titles.length);
  const last = links.last();
  await hydrated(last);
  await last.scrollIntoViewIfNeeded();
  const place = await scrolled(page);
  expect(place).toBeGreaterThan(0);

  const whole = taskOf(page);
  const close = whole.getByRole("button", { name: "Schließen", exact: true });
  for (const leave of [() => close.click(), () => page.goBack()]) {
    await last.focus();
    await page.keyboard.press("Enter");
    await isShownAs(page, "whole");
    await expect(page).toHaveURL(/\/aufgaben\/[0-9a-f-]{36}$/);
    // Only the head of the project is still there, right above the task.
    await expect(links).toHaveCount(0);
    const head = page.getByRole("heading", {
      level: 1,
      name: member.project.name,
    });
    await expect(head).toBeInViewport();
    expect((await head.boundingBox())!.y).toBeLessThan(
      (await whole.boundingBox())!.y,
    );
    await page.keyboard.press("Escape");
    await expect(whole).toBeVisible();
    await leave();
    await expect(whole).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`\\${FILTER}$`));
    await expect.poll(() => scrolled(page)).toBe(place);
    await expect(last).toBeVisible();
  }
});

test("shows a shared address as a whole page, and takes what is written there over to the view", async ({
  page,
  member,
}) => {
  const title = `Geteilt ${member.workspace.name}`;
  const address = member.addTask(title);
  await member.signIn();
  await page.goto(address);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const comment = (root: Locator) =>
    root.getByRole("textbox", { name: "Neuer Kommentar" });
  await expect(comment(main)).toHaveAttribute("contenteditable", "true");
  await comment(main).fill("Halb fertig");
  await (await description(main)).fill("Eben geschrieben");

  await choose(main, "Pop-up");
  await isShownAs(page, "popup");
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(comment(taskOf(page))).toHaveText("Halb fertig");
  await expect(await description(taskOf(page))).toHaveText("Eben geschrieben");
  await page.keyboard.press("Escape");
  await expect(taskOf(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  await expect(page.getByRole("link", { name: title })).toBeVisible();
});

for (const shape of ["popup", "whole"] as const) {
  test(`goes on in the full window when it gets narrower than a ${shape}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const title = `Schmal ${member.workspace.name}`;
    member.addTask(title);
    prefer(member.userId, shape);
    await member.signIn();
    await openFrom(page, member.project.path, title);
    await isShownAs(page, shape);
    const field = await description(taskOf(page));
    await field.focus();
    await page.keyboard.type("Breit,");

    await page.setViewportSize({ width: 800, height: 800 });
    await isShownAs(page, shape);
    if (shape === "popup") {
      expect((await taskOf(page).boundingBox())!.width).toBe(752);
    }
    await page.setViewportSize({ width: 600, height: 800 });
    await isShownAs(page, "sheet");
    expect(await taskOf(page).boundingBox()).toMatchObject({
      x: 0,
      y: 0,
      width: 600,
      height: 800,
    });
    await expect(
      taskOf(page).getByRole("button", { name: "Öffnen als" }),
    ).toHaveCount(0);
    await expect(field).toBeFocused();
    await page.keyboard.type(" schmal,");
    await expect(field).toHaveText("Breit, schmal,");

    await page.setViewportSize({ width: 1280, height: 800 });
    await isShownAs(page, shape);
    await expect(field).toBeFocused();
    await page.keyboard.type(" breit");
    await expect(field).toHaveText("Breit, schmal, breit");
  });
}

test("keeps a whole page whose task somebody deletes, and leaves it after deleting", async ({
  page,
  member,
}) => {
  const title = `Weg ${member.workspace.name}`;
  member.addTask(title);
  prefer(member.userId, "whole");
  await member.signIn();
  await openFrom(page, `${member.project.path}${FILTER}`, title);
  const whole = taskOf(page);
  const comment = whole.getByRole("textbox", { name: "Neuer Kommentar" });
  await expect(comment).toHaveAttribute("contenteditable", "true");
  await comment.fill("Halb fertig");

  member.deleteTask(title);
  await expect(whole.getByText("Diese Aufgabe wurde gelöscht.")).toBeVisible();
  await expect(whole.getByRole("heading", { name: title })).toBeVisible();
  await isShownAs(page, "whole");
  await whole.getByRole("button", { name: "Wiederherstellen" }).press("Enter");
  await expect(whole.getByText("Diese Aufgabe wurde gelöscht.")).toHaveCount(0);
  await expect(comment).toHaveText("Halb fertig");

  const actions = whole.getByRole("button", { name: "Aktionen", exact: true });
  await hydrated(actions);
  await actions.click();
  await page.getByRole("menuitem", { name: "Löschen" }).click();
  await page
    .getByRole("dialog", { name: "Aufgabe löschen" })
    .getByRole("button", { name: "Löschen", exact: true })
    .click();
  await expect(whole).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`\\${FILTER}$`));
  await expect(page.getByText(`„${title}“ gelöscht.`)).toBeVisible();
});

for (const { from, shape } of [
  { from: "the project", shape: "side" },
  { from: "the own tasks", shape: "popup" },
  { from: "the search", shape: "whole" },
] as const) {
  test(`comes back from a changed history to the task over ${from}`, async ({
    page,
    member,
  }) => {
    const word = member.workspace.name.split(" ").at(-1)!;
    const view = {
      "the project": `${member.project.path}${FILTER}`,
      "the own tasks": `/workspaces/${member.workspace.id}/aufgaben?gruppe=status`,
      "the search": `/suche?q=${word}`,
    }[from];
    const first = `Entwurf ${word}`;
    const second = `Reinschrift ${word}`;
    const address = member.addTask(first, { own: true });
    prefer(member.userId, shape);
    await member.signIn();
    const written = await page.request.patch(
      `/api/v1/tasks/${address.split("/").at(-1)}`,
      {
        headers: {
          Origin: new URL(baseUrl).origin,
          "Idempotency-Key": randomUUID(),
        },
        data: { version: 1, title: second },
      },
    );
    expect(written.ok(), await written.text()).toBe(true);

    await openFrom(page, view, second);
    const history = taskOf(page).getByRole("link", {
      name: "Verlauf",
      exact: true,
    });
    await hydrated(history);
    await history.click();
    await expect(page).toHaveURL(new RegExp(`${address}/verlauf$`));
    const old = page.getByRole("main").locator('ol a[href$="von=1"]');
    await hydrated(old);
    await old.click();
    // Another choice begins the restoring anew.
    await expect(page).toHaveURL(/von=1/);
    const compared = page.getByRole("region", {
      name: "Vergleich",
      exact: true,
    });
    await compared.getByText("Ältere Fassung wiederherstellen…").click();
    await compared
      .getByRole("button", { name: "Fassung wiederherstellen" })
      .click();
    await expect(
      compared.getByText(/^Die Fassung ist wiederhergestellt/),
    ).toBeVisible();

    await page
      .getByRole("link", { name: `Zurück zu ${first}`, exact: true })
      .click();
    await isShownAs(page, shape);
    await expect(
      taskOf(page).getByRole("heading", { name: first }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${address}$`));
    await taskOf(page)
      .getByRole("button", { name: "Schließen", exact: true })
      .click();
    await expect(taskOf(page)).toHaveCount(0);
    await expect(page).toHaveURL(
      ({ pathname, search }) => pathname + search === view,
    );
  });
}
