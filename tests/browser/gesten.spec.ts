import type { Locator, Page } from "@playwright/test";
import { expect, hydrated, sql, test } from "./fixtures";

test.use({
  viewport: { width: 375, height: 812 },
  isMobile: true,
  hasTouch: true,
});

type Point = { x: number; y: number };

/** Fingers on an element. Playwright itself only taps, so the events are made here. */
const send = (on: Locator, type: string, ...points: Point[]) => {
  const touches = points.map(({ x, y }, identifier) => ({
    identifier,
    clientX: x,
    clientY: y,
  }));
  return on.dispatchEvent(type, { touches, targetTouches: touches });
};

/** Puts a finger down and moves it in three steps, without lifting it. */
async function pull(
  on: Locator,
  by: Partial<Point>,
  from: Partial<Point> = {},
) {
  const { x = 0, y = 0 } = by;
  const start = { x: 150, y: 300, ...from };
  await send(on, "touchstart", start);
  for (const part of [0.2, 0.6, 1]) {
    await send(on, "touchmove", {
      x: start.x + x * part,
      y: start.y + y * part,
    });
  }
}
const lift = (on: Locator) => send(on, "touchend");
/** So that lifting it is no quick movement. */
const rest = (page: Page) => page.waitForTimeout(150);

const task = (page: Page, title: string) =>
  page.getByRole("main").getByRole("link", { name: title });
const layer = (page: Page) => page.locator("[data-swipe-layer]");
const button = (page: Page, name: string) =>
  layer(page).locator("button", { hasText: name });
const undo = (page: Page) => page.getByRole("button", { name: "Rückgängig" });

/** The effects of a page follow its first rendering: tries until the row uncovers something. */
const uncover = (page: Page, on: Locator, x: number) =>
  expect(async () => {
    await pull(on, { x });
    await expect(layer(page)).toBeVisible({ timeout: 1_000 });
  }).toPass();

/** Keeps whether the page took the last event of the finger away from the browser. */
const watch = (page: Page) =>
  page.evaluate(() => {
    for (const type of ["touchmove", "touchend"]) {
      window.addEventListener(type, ({ defaultPrevented }) => {
        document.documentElement.dataset.taken = String(defaultPrevented);
      });
    }
  });
const expectTaken = (page: Page, isTaken: boolean) =>
  expect(page.locator("html")).toHaveAttribute("data-taken", String(isTaken));

for (const [name, query] of [
  ["the list", ""],
  ["the table", "?darstellung=tabelle"],
] as const) {
  test(`checks a task of ${name} off with a swipe and takes it back`, async ({
    page,
    member,
  }) => {
    const title = `Aufgabe ${member.workspace.name}`;
    member.addTask(title);
    await member.signIn();
    await page.goto(member.project.path + query);
    const link = task(page, title);
    await hydrated(link);

    await uncover(page, link, 60);
    await expect(layer(page)).toHaveText("Erledigt");
    await expect(layer(page)).not.toHaveAttribute("data-ready");
    await lift(link);
    await expect(layer(page)).toHaveCount(0);
    await expect(undo(page)).toHaveCount(0);

    await pull(link, { x: 120 });
    await expect(layer(page)).toHaveAttribute("data-ready");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
    await lift(link);
    await expect(page.getByText(`„${title}“ ist erledigt.`)).toBeVisible();
    await expect(layer(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${member.project.path}[^/]*$`));

    await undo(page).tap();
    await expect(
      page.getByText(`„${title}“ hat wieder den Status von vorher.`),
    ).toBeVisible();
    // The row is that of before once the view has loaded anew.
    await expect(async () => {
      await pull(link, { x: 60 });
      await expect(layer(page)).toHaveText("Erledigt", { timeout: 1_000 });
    }).toPass();
  });
}

test("checks an own task off, which then leaves the view", async ({
  page,
  member,
}) => {
  const title = `Eigene ${member.workspace.name}`;
  member.addTask(title, { own: true });
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/aufgaben`);
  const link = task(page, title);
  await hydrated(link);
  await uncover(page, link, 120);
  await lift(link);
  await expect(link).toHaveCount(0);
  await undo(page).tap();
  await expect(link).toBeVisible();
});

test("shows Mehr and Löschen, which use the menu of the row", async ({
  page,
  member,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);
  await uncover(page, link, -152);
  await lift(link);
  await button(page, "Mehr").tap();
  const menu = page.getByRole("menu", { name: `Aktionen für ${title}` });
  await expect(menu).toBeVisible();
  await expect(layer(page)).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Löschen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The next touch closes the row and does not open the task.
  await watch(page);
  await pull(link, { x: -152 });
  await lift(link);
  await expect(button(page, "Mehr")).toBeVisible();
  await page.evaluate(() => delete document.documentElement.dataset.taken);
  await send(link, "touchstart", { x: 40, y: 300 });
  await lift(link);
  await expectTaken(page, true);
  await expect(layer(page)).toHaveCount(0);

  await pull(link, { x: -152 });
  await lift(link);
  await button(page, "Löschen").tap();
  const question = page.getByRole("dialog", { name: "Aufgabe löschen" });
  await question.getByRole("button", { name: "Löschen" }).tap();
  await expect(link).toHaveCount(0);
  await undo(page).tap();
  await expect(link).toBeVisible();
});

test("leaves a slanted movement to the browser and lets a second finger break off", async ({
  page,
  member,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);
  await uncover(page, link, 120);
  await send(link, "touchstart", { x: 270, y: 300 }, { x: 50, y: 50 });
  await lift(link);
  await expect(layer(page)).toHaveCount(0);

  await watch(page);
  await pull(link, { x: 100, y: 80 });
  await expectTaken(page, false);
  await expect(layer(page)).toHaveCount(0);
  await lift(link);
  await pull(link, { x: -100, y: 0 });
  await expectTaken(page, true);
  await lift(link);
  await expect(undo(page)).toHaveCount(0);
});

test("returns the row and says why when a rule forbids it", async ({
  page,
  member,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  member.addField("Abnahme");
  sql(
    `UPDATE app.project_field SET required = true WHERE project_id = '${member.project.id}';`,
  );
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);
  await uncover(page, link, 120);
  await lift(link);
  await expect(page.getByText(/„Abnahme“ \(Pflicht in/).first()).toBeAttached();
  await expect(layer(page)).toHaveCount(0);
  await expect(undo(page)).toHaveCount(0);

  // What is asked for is a sheet at the bottom. A short pull changes nothing, a long one closes it.
  const sheet = page.getByRole("dialog");
  const heading = sheet.getByRole("heading").first();
  await expect(sheet.getByLabel("Abnahme")).toBeVisible();
  const top = { y: (await heading.boundingBox())!.y + 5 };
  await pull(heading, { y: 60 }, top);
  await rest(page);
  await lift(heading);
  await expect(sheet).toHaveCSS("transform", "none");
  await pull(heading, { y: 150 }, top);
  await lift(heading);
  await expect(sheet).toHaveCount(0);
});

test("offers a reader nothing", async ({ page, member }) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);
  await uncover(page, link, 60);
  await lift(link);
  await expect(layer(page)).toHaveCount(0);

  member.mayEdit(false);
  await page.reload();
  await hydrated(link);
  await expect(
    page.getByRole("button", { name: `Aktionen für ${title}` }),
  ).toHaveCount(0);
  for (const x of [120, -120]) {
    await pull(link, { x });
    await expect(layer(page)).toHaveCount(0);
    await lift(link);
  }
});

test("pulls a menu down only when it is at its top", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 380 });
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const opener = page.getByRole("button", { name: `Aktionen für ${title}` });
  await hydrated(opener);
  await opener.tap();
  const menu = page.getByRole("menu", { name: `Aktionen für ${title}` });
  await expect(menu).toBeVisible();
  await menu.evaluate((element) => (element.scrollTop = 40));
  await watch(page);
  const item = menu.getByRole("menuitem", { name: "Zuständig" });
  await pull(item, { y: 60 }, { y: 200 });
  await expectTaken(page, false);
  await lift(item);
  await expect(menu).toHaveCSS("transform", "none");

  await menu.evaluate((element) => (element.scrollTop = 0));
  await pull(item, { y: 120 }, { y: 200 });
  await expectTaken(page, true);
  await lift(item);
  await expect(menu).toBeHidden();
  await expect(opener).toBeFocused();
  // It opens where it belongs.
  await opener.tap();
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("transform", "none");
});

test("goes back from the left edge, out of a task and out of the project", async ({
  page,
  member,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const arrow = page.locator("[data-edge-arrow]");
  const link = task(page, title);
  await hydrated(link);
  await link.tap();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  const heading = sheet.getByRole("heading", { name: title });
  await expect(heading).toBeVisible();
  await expect(async () => {
    await pull(heading, { x: 100 }, { x: 30 });
    await expect(arrow).toHaveAttribute("data-ready", { timeout: 1_000 });
  }).toPass();
  await lift(heading);
  await expect(sheet).toHaveCount(0);
  await expect(link).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));

  // The strip at the very edge belongs to the system, and too short a way goes nowhere.
  await pull(link, { x: 60 }, { x: 10 });
  await expect(arrow).toHaveCount(0);
  await lift(link);
  await pull(link, { x: 60 }, { x: 30 });
  await expect(arrow).toBeAttached();
  await expect(layer(page)).toHaveCount(0);
  await lift(link);
  await expect(arrow).toHaveCount(0);

  await pull(link, { x: 100 }, { x: 30 });
  await lift(link);
  await expect(page).toHaveURL(
    new RegExp(`/workspaces/${member.workspace.id}/projekte$`),
  );
});

test("restores from the trash with a swipe and takes it back", async ({
  page,
  member,
}) => {
  member.addTask("Verloren");
  member.deleteTask("Verloren");
  await member.signIn();
  await page.goto("/papierkorb");
  const list = page.getByRole("main").getByRole("list", { name: "Treffer" });
  const hit = list.locator("[data-hit]", { hasText: "Verloren" });
  await hydrated(hit);
  await uncover(page, hit, 120);
  await expect(layer(page)).toHaveText("Wiederherstellen");
  await lift(hit);
  await expect(hit).toHaveCount(0);
  await expect(
    page.getByText("„Verloren“ ist wiederhergestellt."),
  ).toBeVisible();
  await undo(page).tap();
  await expect(page.getByText("Es liegt wieder im Papierkorb.")).toBeVisible();
  await expect(hit).toBeVisible();
});

test("moves without transitions when less motion is wanted", async ({
  page,
  member,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);
  await uncover(page, link, -152);
  await lift(link);
  const row = link.locator("xpath=ancestor::*[@data-task-row][1]");
  await expect(row).toHaveCSS("transform", /-152/);
  await expect(row).toHaveCSS("transition-duration", "0s");
  await expect(button(page, "Löschen")).toBeVisible();
});

test("shares the finger with scrolling and with a held entry", async ({
  page,
  member,
  browserName,
}) => {
  // Only there the events come from the browser itself, which then scrolls and clicks.
  test.skip(browserName !== "chromium", "needs CDP");
  await page.setViewportSize({ width: 375, height: 600 });
  const run = member.workspace.name;
  for (let at = 1; at <= 12; at++) member.addTask(`Aufgabe ${at} ${run}`);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, `Aufgabe 3 ${run}`);
  await hydrated(link);
  await uncover(page, link, 60);
  await lift(link);
  await expect(layer(page)).toHaveCount(0);

  const session = await page.context().newCDPSession(page);
  const real = (type: string, ...touchPoints: Point[]) =>
    session.send("Input.dispatchTouchEvent", {
      type: type as "touchStart",
      touchPoints,
    });
  const middle = async () => {
    const box = (await link.boundingBox())!;
    return { x: 120, y: box.y + box.height / 2 };
  };
  await link.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  let from = await middle();
  await real("touchStart", from);
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await real("touchMove", { x: from.x + 60 * part, y: from.y - 120 * part });
  }
  await rest(page);
  await real("touchEnd");
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(before);
  await expect(layer(page)).toHaveCount(0);

  // Held, it is an entry to drag: the row stays.
  await link.scrollIntoViewIfNeeded();
  const entry = link.locator("xpath=ancestor::*[@data-drag-item][1]");
  from = await middle();
  await real("touchStart", from);
  await expect(entry).toHaveCSS("opacity", "0.5");
  await real("touchMove", { x: from.x + 40, y: from.y });
  await real("touchMove", { x: from.x + 120, y: from.y });
  await expect(layer(page)).toHaveCount(0);
  await real("touchCancel");
  await expect(entry).toHaveCSS("opacity", "1");

  from = await middle();
  await real("touchStart", from);
  for (const by of [20, 70, 130]) {
    await real("touchMove", { x: from.x + by, y: from.y });
  }
  await real("touchEnd");
  await expect(
    page.getByText(`„Aufgabe 3 ${run}“ ist erledigt.`),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
