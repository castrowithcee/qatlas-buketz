import type { Locator, Page } from "@playwright/test";
import { typeDate } from "./enter-date";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

// A month far ahead, so that nothing depends on the clock: "heute" is never in it.
const MONTH = "monat=2031-03";
const CALENDAR = `?darstellung=kalender&${MONTH}`;

const dayOf = (page: Page, day: string) =>
  page.getByRole("main").locator(`[data-day="${day}"]`);
const inside = (box: Locator, title: string) =>
  box.getByRole("link", { name: title });
const undated = (page: Page) =>
  page.getByRole("region", { name: "Ohne Deadline" });
const undo = (page: Page) =>
  page.getByRole("button", { name: "Rückgängig" }).first();

/** Sets the deadline of the task at the address, as somebody else would. */
function setDeadline(address: string, set: string) {
  sql(`UPDATE app.task SET ${set} WHERE id = '${address.split("/").at(-1)!}';`);
}

async function drag(page: Page, from: Locator, to: Locator) {
  const middle = async (element: Locator) => {
    const box = (await element.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await from.scrollIntoViewIfNeeded();
  const start = await middle(from);
  const end = await middle(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y + 4, { steps: 8 });
  await page.mouse.move(end.x, end.y, { steps: 2 });
  await expect(page.locator("[data-drag-line]")).toBeVisible();
  await page.mouse.up();
}

test.describe("on a wide screen", () => {
  // High enough for the whole month: a drag to the edge of the window would scroll it.
  test.use({ viewport: { width: 1280, height: 1400 } });

  test("moves a deadline with the mouse, takes it away and back", async ({
    page,
    member,
  }) => {
    const title = `Zieht ${member.workspace.name}`;
    // 00:30 on the 12th in Berlin.
    setDeadline(
      member.addTask(title),
      "deadline_at = '2031-03-11T23:30:00Z', deadline_time_zone = 'UTC'",
    );
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const from = dayOf(page, "2031-03-12");
    const to = dayOf(page, "2031-03-19");
    await hydrated(inside(from, title));

    await drag(page, inside(from, title), to);
    await expect(inside(to, title)).toBeVisible();
    await expect(inside(from, title)).toHaveCount(0);
    // The time stays, as does the page: a drag is no click.
    await expect(inside(to, title)).toHaveAccessibleName(
      /Deadline: 19\.03\.2031, 00:30 Uhr/,
    );
    await expect(page).toHaveURL(new RegExp(MONTH));

    await drag(page, inside(to, title), undated(page));
    await expect(inside(undated(page), title)).toBeVisible();
    await expect(
      page.getByText(`„${title}“ hat keine Deadline mehr.`),
    ).toBeVisible();
    await undo(page).click();
    await expect(inside(to, title)).toHaveAccessibleName(
      /Deadline: 19\.03\.2031, 00:30 Uhr/,
    );
    await expect(inside(undated(page), title)).toHaveCount(0);
  });

  test("moves a task to a project of the sidebar", async ({ page, member }) => {
    const run = member.workspace.name;
    const title = `Wechselt ${run}`;
    member.addProject(`Ziel ${run}`);
    setDeadline(member.addTask(title), "deadline_date = '2031-03-12'");
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const link = inside(dayOf(page, "2031-03-12"), title);
    await hydrated(link);
    await drag(
      page,
      link,
      page
        .getByRole("group", { name: "Seitenleiste" })
        .getByRole("link", { name: `Ziel ${run}`, exact: true }),
    );
    await expect(
      page.getByText(`„${title}“ liegt jetzt in „Ziel ${run}“`),
    ).toBeVisible();
    await expect(link).toHaveCount(0);
  });

  test("changes a deadline through the menu with the keyboard alone", async ({
    page,
    member,
  }) => {
    const title = `Tasten ${member.workspace.name}`;
    setDeadline(member.addTask(title), "deadline_date = '2031-03-12'");
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const link = inside(dayOf(page, "2031-03-12"), title);
    await hydrated(link);

    const menu = page.getByRole("button", { name: `Aktionen für ${title}` });
    await menu.focus();
    await page.keyboard.press("Enter");
    const entry = page.getByRole("menuitem", { name: "Termin ändern" });
    await expect(
      page.getByRole("menuitem", { name: "Status", exact: true }),
    ).toBeFocused();
    for (let at = 0; at < 2; at++) await page.keyboard.press("ArrowDown");
    await expect(entry).toBeFocused();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: `Termin von „${title}“` });
    await typeDate(sheet.getByLabel("Deadline: Datum"), "20.3.2031");
    await sheet.getByRole("button", { name: "Speichern" }).press("Enter");
    await expect(sheet).toHaveCount(0);
    await expect(inside(dayOf(page, "2031-03-20"), title)).toBeVisible();
    // The focus goes with the task.
    await expect(menu).toBeFocused();
    await undo(page).focus();
    await page.keyboard.press("Enter");
    await expect(link).toBeVisible();
  });

  test("goes from day to day with the arrow keys and adds a task on one", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    for (const n of [1, 2, 3, 4, 5]) {
      setDeadline(
        member.addTask(`Voll ${n} ${run}`),
        "deadline_date = '2031-03-13'",
      );
    }
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const day = (name: string) =>
      page
        .getByRole("main")
        .getByRole("button", { name: new RegExp(`^${name}`) });
    await hydrated(day("Samstag, 1. März"));
    await day("Samstag, 1. März").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(day("Samstag, 15. März")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(day("Donnerstag, 13. März, 5 Aufgaben")).toBeFocused();

    // What the day has no room for.
    await expect(
      dayOf(page, "2031-03-13").getByRole("link", { name: /^Voll/ }),
    ).toHaveCount(3);
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", {
      name: "Aufgaben am Donnerstag, 13. März",
    });
    await expect(menu.getByRole("menuitem", { name: /^Voll/ })).toHaveCount(5);
    await menu.getByRole("menuitem", { name: "Aufgabe anlegen" }).click();
    const title = `Neu ${run}`;
    const field = dayOf(page, "2031-03-13").getByRole("textbox");
    await expect(field).toBeFocused();
    await field.fill(title);
    await field.press("Enter");
    await expect(day("Donnerstag, 13. März, 6 Aufgaben")).toBeVisible();
    await expect(inside(dayOf(page, "2031-03-13"), title)).toBeVisible();
  });

  test("turns the pages of a saved view without changing it", async ({
    page,
    member,
  }) => {
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const save = page.getByRole("button", {
      name: "Als neue Ansicht speichern",
    });
    await hydrated(save);
    await save.click();
    const name = page.getByRole("textbox", { name: "Name der Ansicht" });
    await expect(name).toBeFocused();
    await name.press("Escape");
    const open = page
      .getByRole("navigation", { name: "Ansichten" })
      .getByRole("link", { name: /^Neue Ansicht ?\(Kalender/ });
    await expect(open).toHaveAttribute("aria-current", "page");
    const month = (text: string) =>
      page.getByRole("heading", { name: text, exact: true });
    await expect(month("März 2031")).toBeVisible();
    await page.getByRole("link", { name: "Nächster Monat" }).click();
    await expect(month("April 2031")).toBeVisible();
    await expect(open).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "Verwerfen" })).toHaveCount(0);

    // What is stored is the calendar and not its month.
    await goTo(page, (await open.getAttribute("href"))!);
    await expect(
      page.getByRole("heading", { name: "Kalender", exact: true }),
    ).toBeAttached();
    await expect(month("April 2031")).toHaveCount(0);
  });

  test("lets a reader look, and says when somebody else was faster", async ({
    page,
    member,
  }) => {
    const title = `Fremd ${member.workspace.name}`;
    const address = member.addTask(title);
    setDeadline(address, "deadline_date = '2031-03-12'");
    await member.signIn();
    // Once its stream begins, the page reads its data again. It must not learn of the change that way.
    let isCut = false;
    await page.route("**/changes/stream*", (route) => {
      isCut = true;
      return route.abort();
    });
    await page.goto(member.project.path + CALENDAR);
    const from = dayOf(page, "2031-03-12");
    await hydrated(inside(from, title));
    await expect.poll(() => isCut).toBe(true);
    setDeadline(address, "priority = 'high'");
    await drag(page, inside(from, title), dayOf(page, "2031-03-19"));
    await expect(page.getByText(/wurde inzwischen geändert/)).toBeVisible();
    await expect(inside(from, title)).toBeVisible();

    member.mayEdit(false);
    await reload(page);
    await expect(inside(from, title)).toBeVisible();
    await expect(page.locator("[data-drag-item]")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: `Aktionen für ${title}` }),
    ).toHaveCount(0);
  });

  test("adds an own task on a day in the project it chooses", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    setDeadline(
      member.addTask(`Meine ${run}`, { own: true }),
      "deadline_date = '2031-03-12'",
    );
    await member.signIn();
    await page.goto(`/workspaces/${member.workspace.id}/aufgaben${CALENDAR}`);
    await expect(
      inside(dayOf(page, "2031-03-12"), `Meine ${run}`),
    ).toBeVisible();
    const day = dayOf(page, "2031-03-19");
    const add = day.getByRole("button", { name: /anlegen$/ });
    await hydrated(add);
    await day.hover();
    await add.click();
    const sheet = page.getByRole("dialog", { name: "Neue Aufgabe" });
    await expect(sheet.getByLabel("Deadline")).toHaveText("Mi., 19. März 2031");
    await sheet.getByLabel("Titel").fill(`Neue ${run}`);
    await sheet.getByRole("button", { name: "Anlegen" }).click();
    await expect(sheet.getByText(`„Neue ${run}“ angelegt.`)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(inside(day, `Neue ${run}`)).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("lists the chosen day and adds a task there", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    setDeadline(
      member.addTask(`Fällig ${run}`),
      "deadline_date = '2031-03-12'",
    );
    member.addTask(`Offen ${run}`);
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const main = page.getByRole("main");
    const day = main.getByRole("link", {
      name: "Mittwoch, 12. März, 1 Aufgabe",
    });
    await hydrated(day);
    // The first day of a month without today.
    await expect(day).not.toHaveAttribute("aria-current");
    // The closed menu of the day says it, too.
    const nothing = main.getByText("Nichts fällig.").filter({ visible: true });
    await expect(nothing).toHaveCount(1);
    await day.click();
    await expect(
      main.getByRole("heading", { name: "Mittwoch, 12. März" }),
    ).toBeVisible();
    await expect(day).toHaveAttribute("aria-current", "date");
    await expect(
      main.getByRole("link", { name: `Fällig ${run}` }),
    ).toBeVisible();
    await expect(
      main.getByRole("link", { name: `Offen ${run}` }),
    ).toBeVisible();

    await main
      .getByRole("button", { name: "Aufgabe am Mittwoch, 12. März anlegen" })
      .click();
    const field = main.getByRole("textbox", { name: /^Name der neuen/ });
    await expect(field).toBeFocused();
    await field.fill(`Neu ${run}`);
    await field.press("Enter");
    await expect(main.getByRole("link", { name: `Neu ${run}` })).toBeVisible();
    await expect(
      main.getByRole("link", { name: "Mittwoch, 12. März, 2 Aufgaben" }),
    ).toBeVisible();

    // Nothing reaches beyond the screen, also with large text.
    for (const size of ["100%", "200%"]) {
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = text;
      }, size);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          ),
        )
        .toBeLessThanOrEqual(0);
    }
  });

  test("turns the page when a finger swipes across", async ({
    page,
    member,
    browserName,
  }) => {
    // Playwright itself only taps.
    test.skip(browserName !== "chromium", "needs CDP");
    await member.signIn();
    await page.goto(member.project.path + CALENDAR);
    const main = page.getByRole("main");
    const day = main.getByRole("link", { name: /^Mittwoch, 12\. März/ });
    await hydrated(day);
    const { x, y } = (await day.boundingBox())!;
    const session = await page.context().newCDPSession(page);
    const send = (type: string, ...touchPoints: { x: number; y: number }[]) =>
      session.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints,
      });
    const from = { x: x + 200, y: y + 20 };
    await send("touchStart", from);
    for (const by of [30, 80, 150]) {
      await send("touchMove", { x: from.x - by, y: from.y });
    }
    await send("touchEnd");
    await expect(
      main.getByRole("heading", { name: "April 2031" }),
    ).toBeVisible();
    await main.getByRole("link", { name: "Voriger Monat" }).click();
    await expect(
      main.getByRole("heading", { name: "März 2031" }),
    ).toBeVisible();
  });
});
