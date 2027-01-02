import type { Locator, Page } from "@playwright/test";
import { enterDate } from "./enter-date";
import { expect, hydrated, reload, sql, test } from "./fixtures";

const CHART = "?darstellung=gantt";
const overview = (workspace: { id: string }) =>
  `/workspaces/${workspace.id}/projekte${CHART}`;
const chart = (page: Page) => page.getByRole("region", { name: "Zeitplan" });
const barOf = (page: Page, name: string) =>
  chart(page).getByRole("link", { name: `${name}, ` });
const middleOf = async (element: Locator) => {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const reachesBeyond = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/** Lets the member manage a project of its own, far ahead so that nothing depends on the clock. */
function manage(
  member: { userId: string; addProject: (name: string) => { id: string } },
  name: string,
  period: [string, string] | null,
) {
  const { id } = member.addProject(name);
  const [start, target] = (period ?? []).map((day) => `'${day}'`);
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${id}' AND user_id = '${member.userId}';
UPDATE app.project SET start_date = ${start ?? "NULL"}, target_date = ${target ?? "NULL"} WHERE id = '${id}';`,
  );
  return id;
}

test("moves a project in time by mouse and keys, but only who manages it", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const run = member.workspace.name;
  const own = `Eigenes ${run}`;
  const id = manage(member, own, ["2031-03-03", "2031-03-07"]);
  sql(
    `UPDATE app.project SET start_date = '2031-03-03', target_date = '2031-03-07' WHERE id = '${member.project.id}';`,
  );
  await member.signIn();
  await page.goto(overview(member.workspace));
  const bar = barOf(page, own);
  await hydrated(bar);
  await bar.scrollIntoViewIfNeeded();
  await bar.hover();
  // Sixteen pixels a day.
  const { x, y } = await middleOf(bar);
  await page.mouse.down();
  await page.mouse.move(x + 16, y, { steps: 3 });
  await page.mouse.move(x + 32, y, { steps: 3 });
  await expect(page.locator("[data-move-label]")).toHaveText(
    "5. März 2031 bis 9. März 2031",
  );
  await page.mouse.up();
  await expect(page.getByText(`Zeitraum von „${own}“ geändert.`)).toBeVisible();
  await expect(bar).toHaveAccessibleName(/05\.03\.2031 bis 09\.03\.2031/);

  await bar.focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(bar).toHaveAccessibleName(/05\.03\.2031 bis 10\.03\.2031/);
  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(bar).toHaveAccessibleName(/05\.03\.2031 bis 09\.03\.2031/);
  await reload(page);
  await expect(bar).toHaveAccessibleName(/05\.03\.2031 bis 09\.03\.2031/);

  const foreign = barOf(page, member.project.name);
  await expect(foreign).toBeAttached();
  await expect(foreign.locator("[data-gantt-part]")).toHaveCount(0);
  await bar.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(id));
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("sets the first dates, moves a held bar and opens its menu", async ({
    page,
    member,
    browserName,
  }) => {
    const run = member.workspace.name;
    const [dated, open] = [`Geplant ${run}`, `Offen ${run}`];
    manage(member, dated, ["2031-03-03", "2031-03-07"]);
    manage(member, open, null);
    await member.signIn();
    await page.goto(overview(member.workspace));
    const set = page.getByRole("button", { name: `Termin setzen: ${open}` });
    await hydrated(set);
    await set.tap();
    const sheet = page.getByRole("dialog", { name: `Zeitraum von „${open}“` });
    await enterDate(sheet.getByLabel("Beginn"), "2031-03-10");
    await enterDate(sheet.getByLabel("Zieltermin"), "2031-03-14");
    await sheet.getByRole("button", { name: "Speichern" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(barOf(page, open)).toHaveAccessibleName(
      /10\.03\.2031 bis 14\.03\.2031/,
    );
    for (const size of ["200%", "100%"]) {
      await page.evaluate((text) => {
        document.documentElement.style.fontSize = text;
      }, size);
      await expect.poll(() => reachesBeyond(page)).toBeLessThanOrEqual(0);
    }

    // Playwright itself only taps.
    if (browserName !== "chromium") return;
    const bar = barOf(page, dated);
    await bar.scrollIntoViewIfNeeded();
    const session = await page.context().newCDPSession(page);
    const send = (type: string, ...touchPoints: { x: number; y: number }[]) =>
      session.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints,
      });
    // Nine pixels a day.
    const from = await middleOf(bar);
    await send("touchStart", from);
    await expect(bar).toHaveCSS("opacity", "0.5");
    for (const by of [14, 20, 27]) {
      await send("touchMove", { x: from.x + by, y: from.y });
    }
    await send("touchEnd");
    await expect(bar).toHaveAccessibleName(/06\.03\.2031 bis 10\.03\.2031/);
    await send("touchStart", await middleOf(bar));
    await expect(bar).toHaveCSS("opacity", "0.5");
    await send("touchEnd");
    await expect(
      page.getByRole("menuitem", { name: "Zeitraum ändern" }),
    ).toBeVisible();
  });
});
