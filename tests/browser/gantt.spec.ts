import type { Locator, Page } from "@playwright/test";
import { expect, hydrated, sql, test } from "./fixtures";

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
    sql(
      `INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id) VALUES ('${idOf(ids[1]!)}', '${idOf(ids[0]!)}', '${member.workspace.id}');`,
    );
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
    await expect(chart(page).getByText("März 2031")).toBeVisible();
    await expect(today(page)).not.toBeInViewport();
    expect(await reachesBeyond(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Heute", exact: true }).click();
    await expect(today(page)).toBeInViewport();

    // The device remembers the scale. A bar opens its task without a mouse.
    await page.reload();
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
    const id = new URL(page.url()).searchParams.get("ansicht")!;
    await page.goto(`${member.project.path}?ansicht=${id}`);
    await expect(chart(page)).toBeVisible();
    await expect(page.getByRole("link", { name: "Verwerfen" })).toHaveCount(0);
    await hydrated(trigger);
    await trigger.click();
    await expect(rule("Nur bei Überschneidung verschieben")).toHaveAttribute(
      "aria-checked",
      "true",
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
    const middle = async (element: Locator) => {
      const box = (await element.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const from = await middle(name);
    const to = await middle(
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
    member.mayEdit(false);
    await member.signIn();
    for (const path of [
      member.project.path,
      `/workspaces/${member.workspace.id}/aufgaben`,
    ]) {
      await page.goto(path + CHART);
      await expect(barOf(page, title)).toBeAttached();
      await expect(
        chart(page).getByText("Ohne Deadline", { exact: true }),
      ).toBeVisible();
      await expect(chart(page).getByRole("button")).toHaveCount(0);
      await expect(page.locator("[data-drag-item]")).toHaveCount(0);
    }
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
    await sheet.getByLabel("Deadline: Datum").fill("2031-03-14");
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
});
