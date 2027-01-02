import type { Locator, Page } from "@playwright/test";
import { enterDate } from "./enter-date";
import {
  expect,
  goTo,
  hydrated,
  openBeside,
  reload,
  sql,
  test,
} from "./fixtures";

// The tasks lie far ahead, so that nothing depends on the clock: only "heute" does, and the chart
// says itself where that is.
const CHART = "?darstellung=gantt&gruppe=keine";

const chart = (page: Page) => page.getByRole("region", { name: "Zeitplan" });
/** The bar of a task. What it is called goes on with its dates. */
const barOf = (page: Page, title: string) =>
  chart(page).getByRole("link", { name: `${title}, ` });
const nameOf = (page: Page, title: string) =>
  chart(page).getByRole("link", { name: title, exact: true });
const today = (page: Page) => page.locator("[data-today]");
const scale = (page: Page, name: string) =>
  page.getByRole("radio", { name, exact: true });

/** Sets the dates of the task at the address, as somebody else would. */
function setDates(address: string, planned: string | null, deadline: string) {
  const day = (value: string | null) => (value ? `'${value}'` : "NULL");
  sql(
    `UPDATE app.task SET planned_date = ${day(planned)}, deadline_date = ${day(deadline)} WHERE id = '${idOf(address)}';`,
  );
}
const idOf = (address: string) => address.split("/").at(-1)!;
const widthOf = async (element: Locator) =>
  Math.round((await element.boundingBox())!.width);
const reachesBeyond = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/** Lets the second task wait for the first, as somebody else would. */
const connect = (first: string, next: string, workspaceId: string) =>
  sql(
    `INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${idOf(next)}', '${idOf(first)}', '${workspaceId}');`,
  );
const middleOf = async (element: Locator) => {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** Presses the element with the mouse and moves it by whole days of the scale "Wochen". */
async function pull(page: Page, element: Locator, days: number) {
  await element.hover();
  const { x, y } = await middleOf(element);
  await page.mouse.down();
  await page.mouse.move(x + (days * 16) / 2, y, { steps: 3 });
  await page.mouse.move(x + days * 16, y, { steps: 3 });
}
const part = (bar: Locator, name: "start" | "end" | "link") =>
  bar.locator(`[data-gantt-part="${name}"]`);
const undo = (page: Page) =>
  page.getByRole("button", { name: "Rückgängig" }).first();

test.describe("on a wide screen", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("shows bars in their scale, what waits for what, and today", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const [first, next] = [`Erste ${run}`, `Zweite ${run}`];
    const ids = [first, next].map((title) => member.addTask(title));
    setDates(ids[0]!, "2031-03-03", "2031-03-07");
    setDates(ids[1]!, "2031-03-06", "2031-03-15");
    connect(ids[0]!, ids[1]!, member.workspace.id);
    await member.signIn();
    await page.goto(member.project.path + CHART);
    await hydrated(chart(page));

    await expect(today(page)).toBeInViewport();
    await expect(page.getByText("1 Konflikt", { exact: true })).toBeVisible();
    await expect(page.locator('[data-line="conflict"]')).toHaveCount(1);
    await expect(barOf(page, next)).toHaveAccessibleName(
      new RegExp(
        `06\\.03\\.2031 bis 15\\.03\\.2031, .*wartet auf „${first}“, Konflikt`,
      ),
    );
    // Five and ten days, whatever the scale is.
    for (const [name, day] of [
      ["Wochen", 16],
      ["Monate", 6],
      ["Tage", 28],
    ] as const) {
      // The radio itself is hidden behind its name.
      await page
        .getByRole("group", { name: "Maßstab" })
        .getByText(name, { exact: true })
        .click();
      await expect(scale(page, name)).toBeChecked();
      await expect.poll(() => widthOf(barOf(page, first))).toBe(5 * day);
      expect(await widthOf(barOf(page, next))).toBe(10 * day);
    }

    await barOf(page, first).scrollIntoViewIfNeeded();
    await expect(
      chart(page).getByText("März 2031", { exact: true }),
    ).toBeVisible();
    await expect(today(page)).not.toBeInViewport();
    expect(await reachesBeyond(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Heute", exact: true }).click();
    await expect(today(page)).toBeInViewport();

    // The device remembers the scale. A bar opens its task without a mouse.
    await reload(page);
    await expect(scale(page, "Tage")).toBeChecked();
    await hydrated(barOf(page, first));
    await barOf(page, first).focus();
    await expect(barOf(page, first)).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(ids[0]!));
  });

  test("keeps with the view what moving a task does", async ({
    page,
    member,
  }) => {
    member.addTask(`Regel ${member.workspace.name}`);
    await member.signIn();
    await page.goto(member.project.path + CHART);
    const trigger = page.getByRole("button", { name: "Anzeige", exact: true });
    await hydrated(trigger);
    await trigger.click();
    const menu = page.getByRole("menu", { name: "Anzeige" });
    const rule = (name: string) => menu.getByRole("menuitemradio", { name });
    await expect(rule("Nicht verschieben, Konflikte zeigen")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // One right after the other, without waiting for the page in between.
    await rule("Nur bei Überschneidung verschieben").click();
    await menu
      .getByRole("menuitemcheckbox", { name: "Wochenenden überspringen" })
      .click();
    await expect(page).toHaveURL(/abhaengige=ueberschneidung/);
    await expect(page).toHaveURL(/wochenenden=ohne/);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await page
      .getByRole("button", { name: "Als neue Ansicht speichern" })
      .click();
    const name = page.getByRole("textbox", { name: "Name der Ansicht" });
    await expect(name).toBeFocused();
    await name.press("Escape");
    const open = page
      .getByRole("navigation", { name: "Ansichten" })
      .getByRole("link", { name: /^Neue Ansicht ?\(Gantt/ });
    await expect(open).toHaveAttribute("aria-current", "page");
    const other = await openBeside(page, (await open.getAttribute("href"))!);
    await expect(chart(other)).toBeVisible();
    await expect(other.getByRole("link", { name: "Verwerfen" })).toHaveCount(0);
    const display = other.getByRole("button", { name: "Anzeige", exact: true });
    await hydrated(display);
    await display.click();
    await expect(
      other.getByRole("menuitemradio", {
        name: "Nur bei Überschneidung verschieben",
      }),
    ).toHaveAttribute("aria-checked", "true");
  });

  test("moves a bar with those that wait for it, and takes that back", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const [first, next] = [`Erste ${run}`, `Zweite ${run}`];
    const ids = [first, next].map((title) => member.addTask(title));
    setDates(ids[0]!, "2031-03-03", "2031-03-07");
    setDates(ids[1]!, "2031-03-08", "2031-03-10");
    connect(ids[0]!, ids[1]!, member.workspace.id);
    await member.signIn();
    await page.goto(
      `${member.project.path}${CHART}&abhaengige=ueberschneidung`,
    );
    const address = page.url();
    const [bar, waiting] = [barOf(page, first), barOf(page, next)];
    await hydrated(bar);
    const label = page.locator("[data-move-label]");

    // Escape leaves everything as it was.
    await pull(page, bar, 3);
    await expect(label).toHaveText("6. März 2031 bis 10. März 2031");
    await page.keyboard.press("Escape");
    await expect(label).toHaveCount(0);
    await page.mouse.up();
    await expect(undo(page)).toHaveCount(0);

    await pull(page, bar, 3);
    await expect(label).toHaveText("6. März 2031 bis 10. März 2031");
    await page.mouse.up();
    await expect(
      page.getByText(
        `„${first}“: 6. März 2031 bis 10. März 2031. 1 abhängige Aufgabe mitgezogen.`,
      ),
    ).toBeVisible();
    await expect(bar).toHaveAccessibleName(/06\.03\.2031 bis 10\.03\.2031/);
    await expect(waiting).toHaveAccessibleName(/11\.03\.2031 bis 13\.03\.2031/);
    // It was no click.
    expect(page.url()).toBe(address);
    await undo(page).click();
    await expect(bar).toHaveAccessibleName(/03\.03\.2031 bis 07\.03\.2031/);
    await expect(waiting).toHaveAccessibleName(/08\.03\.2031 bis 10\.03\.2031/);

    // What somebody else changed since stays.
    await pull(page, part(bar, "end"), 2);
    await page.mouse.up();
    await expect(bar).toHaveAccessibleName(/03\.03\.2031 bis 09\.03\.2031/);
    setDates(ids[0]!, "2031-03-03", "2031-03-20");
    await undo(page).click();
    await expect(page.getByText(/wurde seitdem geändert/)).toBeVisible();
    await expect(bar).toHaveAccessibleName(/03\.03\.2031 bis 20\.03\.2031/);
  });

  test("moves a bar with the keys, which keep it", async ({ page, member }) => {
    const title = `Tasten ${member.workspace.name}`;
    setDates(member.addTask(title), "2031-03-03", "2031-03-07");
    await member.signIn();
    await page.goto(member.project.path + CHART);
    const bar = barOf(page, title);
    await hydrated(bar);
    await bar.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(bar).toHaveAccessibleName(/05\.03\.2031 bis 10\.03\.2031/);
    await expect(bar).toBeFocused();
    // Right after the answer the next one builds on it.
    await page.keyboard.press("ArrowLeft");
    await expect(bar).toHaveAccessibleName(/04\.03\.2031 bis 09\.03\.2031/);
    await expect(bar).toBeFocused();
    await expect(undo(page)).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/aufgaben\//);
  });

  test("connects two tasks from the dot and releases them in the menu", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const [first, next] = [`Erste ${run}`, `Zweite ${run}`];
    setDates(member.addTask(first), "2031-03-03", "2031-03-07");
    setDates(member.addTask(next), "2031-03-10", "2031-03-14");
    await member.signIn();
    await page.goto(member.project.path + CHART);
    const bar = barOf(page, first);
    await hydrated(bar);
    /** Drags from the dot of one to the name of the other. */
    const lead = async (from: string, to: string) => {
      await barOf(page, from).hover();
      await part(barOf(page, from), "link").hover();
      await page.mouse.down();
      const target = await middleOf(nameOf(page, to));
      await page.mouse.move(target.x + 40, target.y, { steps: 6 });
      await page.mouse.move(target.x, target.y, { steps: 2 });
      await expect(
        page.getByText(`„${to}“ wartet dann auf „${from}“`),
      ).toBeVisible();
      await page.mouse.up();
    };
    await lead(first, next);
    await expect(
      page.getByText(`„${next}“ wartet jetzt auf „${first}“.`),
    ).toBeVisible();
    await expect(page.locator("[data-line]")).toHaveCount(1);
    await lead(next, first);
    await expect(page.getByText(/Das ergäbe einen Kreis/)).toBeVisible();
    await expect(page.locator("[data-line]")).toHaveCount(1);

    await nameOf(page, next).hover();
    await page.getByRole("button", { name: `Aktionen für ${next}` }).click();
    await page.getByRole("menuitem", { name: "Wartet auf" }).click();
    const choice = page.getByRole("menuitemcheckbox", { name: first });
    await expect(choice).toHaveAttribute("aria-checked", "true");
    await choice.click();
    await expect(
      page.getByText(`„${next}“ wartet nicht mehr auf „${first}“.`),
    ).toBeVisible();
    await expect(page.locator("[data-line]")).toHaveCount(0);
    await undo(page).click();
    await expect(page.locator("[data-line]")).toHaveCount(1);
  });

  test("asks in the menu for both dates and names the rule", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const [first, next] = [`Erste ${run}`, `Zweite ${run}`];
    const ids = [first, next].map((title) => member.addTask(title));
    setDates(ids[0]!, "2031-03-03", "2031-03-07");
    setDates(ids[1]!, "2031-03-10", "2031-03-12");
    connect(ids[0]!, ids[1]!, member.workspace.id);
    await member.signIn();
    await page.goto(`${member.project.path}${CHART}&abhaengige=abstand`);
    const name = nameOf(page, first);
    await hydrated(name);
    await name.hover();
    await page.getByRole("button", { name: `Aktionen für ${first}` }).click();
    await page.getByRole("menuitem", { name: "Termin ändern" }).click();
    const sheet = page.getByRole("dialog", { name: `Termin von „${first}“` });
    await expect(
      sheet.getByText(/immer mit gleichem Abstand verschieben/),
    ).toBeVisible();
    await enterDate(sheet.getByLabel("Beginn: Datum"), "2031-03-04");
    await enterDate(sheet.getByLabel("Deadline: Datum"), "2031-03-09");
    await sheet.getByRole("button", { name: "Speichern" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(barOf(page, first)).toHaveAccessibleName(
      /04\.03\.2031 bis 09\.03\.2031/,
    );
    await expect(barOf(page, next)).toHaveAccessibleName(
      /12\.03\.2031 bis 14\.03\.2031/,
    );
  });

  test("moves a task by its name to a project of the sidebar", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const title = `Wechselt ${run}`;
    member.addProject(`Ziel ${run}`);
    setDates(member.addTask(title), null, "2031-03-12");
    await member.signIn();
    await page.goto(member.project.path + CHART);
    const name = nameOf(page, title);
    await hydrated(name);
    const from = await middleOf(name);
    const to = await middleOf(
      page
        .getByRole("group", { name: "Seitenleiste" })
        .getByRole("link", { name: `Ziel ${run}`, exact: true }),
    );
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y + 4, { steps: 8 });
    await page.mouse.move(to.x, to.y, { steps: 2 });
    await expect(page.locator("[data-drag-line]")).toBeVisible();
    await page.mouse.up();
    await expect(
      page.getByText(`„${title}“ liegt jetzt in „Ziel ${run}“`),
    ).toBeVisible();
    await expect(name).toHaveCount(0);
  });

  test("shows the own tasks, and to a reader no way to change them", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const title = `Meine ${run}`;
    setDates(member.addTask(title, { own: true }), "2031-03-03", "2031-03-07");
    member.addTask(`Offen ${run}`, { own: true });
    await member.signIn();
    await page.goto(`/workspaces/${member.workspace.id}/aufgaben${CHART}`);
    await expect(barOf(page, title)).toBeAttached();
    await expect(
      chart(page).getByRole("button", { name: `Termin setzen: Offen ${run}` }),
    ).toBeVisible();

    // Without the right to edit a task is nobody's own any more.
    member.mayEdit(false);
    await goTo(page, member.project.path + CHART);
    await expect(barOf(page, title)).toBeAttached();
    await expect(
      chart(page).getByText("Ohne Deadline", { exact: true }),
    ).toBeVisible();
    await expect(chart(page).getByRole("button")).toHaveCount(0);
    await expect(page.locator("[data-drag-item]")).toHaveCount(0);
    await expect(page.locator("[data-gantt-part]")).toHaveCount(0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("keeps the names in sight, sets a deadline and holds large text", async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const [dated, open] = [`Fällig ${run}`, `Ohne ${run}`];
    setDates(member.addTask(dated), null, "2031-03-12");
    member.addTask(open);
    await member.signIn();
    await page.goto(member.project.path + CHART);
    await hydrated(chart(page));
    const name = nameOf(page, dated);
    const before = (await name.boundingBox())!;
    await barOf(page, dated).scrollIntoViewIfNeeded();
    await expect(barOf(page, dated)).toBeInViewport();
    expect((await name.boundingBox())!.x).toBeCloseTo(before.x, 0);
    // The row of the name is the target, and the bar takes the height of it.
    const target = (await barOf(page, dated).boundingBox())!;
    expect(target.height).toBeGreaterThanOrEqual(44);

    await page.getByRole("button", { name: "Heute", exact: true }).click();
    await page.getByRole("button", { name: `Termin setzen: ${open}` }).click();
    const sheet = page.getByRole("dialog", { name: `Termin von „${open}“` });
    await enterDate(sheet.getByLabel("Deadline: Datum"), "2031-03-14");
    await sheet.getByRole("button", { name: "Speichern" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(barOf(page, open)).toHaveAccessibleName(
      /Deadline: 14\.03\.2031/,
    );

    // Nothing reaches beyond the screen, also with large text.
    for (const size of ["100%", "200%"]) {
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = text;
      }, size);
      await expect.poll(() => reachesBeyond(page)).toBeLessThanOrEqual(0);
    }
    const names = (await name.boundingBox())!;
    expect(names.x + names.width).toBeLessThan(200);
  });

  test("moves a held bar, opens it when tapped, and scales with two fingers", async ({
    page,
    member,
    browserName,
  }) => {
    // Playwright itself only taps.
    test.skip(browserName !== "chromium", "needs CDP");
    const title = `Finger ${member.workspace.name}`;
    const address = member.addTask(title);
    setDates(address, "2031-03-03", "2031-03-07");
    await member.signIn();
    await page.goto(member.project.path + CHART);
    const bar = barOf(page, title);
    await hydrated(bar);
    await bar.scrollIntoViewIfNeeded();
    const session = await page.context().newCDPSession(page);
    const send = (type: string, ...points: { x: number; y: number }[]) =>
      session.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: points.map((point, id) => ({ ...point, id })),
      });
    // Nine pixels a day.
    const from = await middleOf(bar);
    await send("touchStart", from);
    await expect(bar).toHaveCSS("opacity", "0.5");
    for (const by of [14, 20, 27]) {
      await send("touchMove", { x: from.x + by, y: from.y });
    }
    await expect(page.locator("[data-move-label]")).toHaveText(
      "6. März 2031 bis 10. März 2031",
    );
    await send("touchEnd");
    await expect(bar).toHaveAccessibleName(/06\.03\.2031 bis 10\.03\.2031/);
    await expect(page).not.toHaveURL(/\/aufgaben\//);

    // Held without moving it, the menu opens as in the other views.
    await send("touchStart", await middleOf(bar));
    await expect(bar).toHaveCSS("opacity", "0.5");
    await send("touchEnd");
    const menu = page.getByRole("menu", { name: `Aktionen für ${title}` });
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // The day between the fingers stays there.
    expect(await widthOf(bar)).toBe(5 * 9);
    const { x, y } = await middleOf(bar);
    await send("touchStart", { x: x - 20, y });
    await send("touchStart", { x: x - 20, y }, { x: x + 20, y });
    for (const apart of [25, 30, 40]) {
      await send("touchMove", { x: x - apart, y }, { x: x + apart, y });
    }
    await send("touchEnd");
    await expect.poll(() => widthOf(bar)).toBe(2 * 5 * 9);
    expect(Math.abs((await middleOf(bar)).x - x)).toBeLessThan(3);
    await page
      .getByRole("group", { name: "Maßstab" })
      .getByText("Wochen", { exact: true })
      .click();
    await expect.poll(() => widthOf(bar)).toBe(5 * 9);

    await bar.tap();
    await expect(page).toHaveURL(new RegExp(idOf(address)));
  });
});
