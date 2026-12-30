import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, reload, test } from "./fixtures";

type Member = { project: { id: string; path: string } };

const TABLE = `| Region | Dauer | Kosten |
| --- | --- | --- |
| Deutschland | drei Tage | sieben |
| Italien | fünf Tage | zwölf |
| Schweiz | sechs Tage | zwanzig |
`;

/** Opens a page with this content in the project of the member. */
async function openPage(page: Page, { project }: Member, content: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Tabelle", content },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  await page.goto(`${project.path}/dokumentation/${id}`);
  await expect(field(page).locator("table")).toBeVisible();
  return async () =>
    (await page.request.get(`/api/v1/pages/${id}/content`)).text();
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
/** Without those that a drag only shows. */
const rows = (page: Page) => field(page).locator("tr:not([data-growth])");
const growth = (page: Page) => field(page).locator("[data-growth]");
const cell = (page: Page, text: string) =>
  field(page).locator("th, td").getByText(text, { exact: true });
const bar = (page: Page) =>
  page.getByRole("toolbar", { name: "Tabelle bearbeiten" });
const button = (page: Page, name: string) =>
  bar(page).getByRole("button", { name });
const ROW = "Zeile verschieben oder ändern";
const COLUMN = "Spalte verschieben oder ändern";

const columnOf = (page: Page, index: number) =>
  rows(page)
    .locator(`:is(th, td):nth-child(${index + 1})`)
    .allTextContents();

async function middleOf(element: Locator) {
  const { x, y, width, height } = (await element.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}
/** The way of a drag for so many rows. */
const wayFor = async (page: Page, count: number) =>
  count * (await rows(page).last().boundingBox())!.height;

/** Moves the mouse onto the cell until the handles stand beside it. */
const point = (page: Page, text: string) =>
  expect(async () => {
    await page.mouse.move(0, 0);
    await cell(page, text).hover();
    await expect(button(page, ROW)).toBeVisible({ timeout: 1_000 });
  }).toPass();

/** The key for shortcuts on the system that the browser says it runs on. */
const modifier = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";

test("adds four rows with one drag, and one step takes them back", async ({
  page,
  member,
}) => {
  await member.signIn();
  const markdown = await openPage(page, member, TABLE);
  await point(page, "Dauer");
  const from = await middleOf(button(page, "Zeile hinzufügen"));
  const way = await wayFor(page, 1);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 6 * way, { steps: 6 });
  await expect(growth(page)).toHaveCount(6);
  await expect(page.locator("[data-drag-label]")).toHaveText("6 Zeilen");
  // Back again, those that are not let go yet disappear.
  await page.mouse.move(from.x, from.y + 4 * way, { steps: 4 });
  await expect(growth(page)).toHaveCount(4);
  await expect(page.locator("[data-drag-label]")).toHaveText("4 Zeilen");
  await expect(rows(page)).toHaveCount(4);
  await page.mouse.up();
  await expect(growth(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(8);
  await expect(field(page)).toBeFocused();

  const mod = await modifier(page);
  await page.keyboard.press(`${mod}+z`);
  await expect(rows(page)).toHaveCount(4);
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect(rows(page)).toHaveCount(8);
  await rows(page).nth(4).locator("td").first().click();
  await page.keyboard.type("Polen");
  await expect(rows(page).nth(4)).toHaveText("Polen");
  await expect.poll(markdown).toContain("| Polen |  |  |");
  await reload(page);
  await expect(rows(page)).toHaveCount(8);
});

test("adds four rows with the menu of the handle, with the keyboard alone", async ({
  page,
  member,
}) => {
  await member.signIn();
  const markdown = await openPage(page, member, TABLE);
  await cell(page, "Schweiz").click();
  await expect(field(page)).toBeFocused();
  await page.mouse.move(0, 0);
  const menu = page.getByRole("menu", { name: "Zeile" });
  for (const count of [4, 5, 6, 7]) {
    // Right after the choice before, whose menu the browser may not have told to be closed yet.
    await page.keyboard.press("Alt+F10");
    await expect(button(page, ROW)).toBeFocused();
    await expect(menu).toBeHidden();
    await expect(rows(page)).toHaveCount(count);
    await page.keyboard.press("Enter");
    await expect(
      menu.getByRole("menuitem", { name: "Zeile darüber" }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
  }
  await expect(menu).toBeHidden();
  await expect(rows(page)).toHaveCount(8);
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Polen");
  await expect(rows(page).last()).toHaveText("Polen");
  await expect.poll(markdown).toContain("| Polen |  |  |");
});

test("moves a row and a column at their handles, and the header stays", async ({
  page,
  member,
}) => {
  await member.signIn();
  const markdown = await openPage(page, member, TABLE);
  const drag = async (name: string, to: { x: number; y: number }) => {
    const from = await middleOf(button(page, name));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await expect(page.locator("[data-drag-line]")).toBeVisible();
    await page.mouse.up();
    await expect(page.locator("[data-drag-line]")).toHaveCount(0);
  };

  // As far up as it goes.
  await point(page, "Schweiz");
  await drag(ROW, await middleOf(cell(page, "Region")));
  await expect
    .poll(() => columnOf(page, 0))
    .toEqual(["Region", "Schweiz", "Deutschland", "Italien"]);

  await point(page, "Dauer");
  const last = (await field(page).locator("th").last().boundingBox())!;
  await drag(COLUMN, { x: last.x + last.width - 5, y: last.y + 5 });
  await expect
    .poll(() => rows(page).first().locator("th").allTextContents())
    .toEqual(["Region", "Kosten", "Dauer"]);

  // The same with a click, without a way.
  await point(page, "Italien");
  await button(page, ROW).click();
  await page.getByRole("menuitem", { name: "Nach oben verschieben" }).click();
  await expect.poll(markdown).toBe(`| Region | Kosten | Dauer |
| --- | --- | --- |
| Schweiz | zwanzig | sechs Tage |
| Italien | zwölf | fünf Tage |
| Deutschland | sieben | drei Tage |
`);
});

test("leaves a row in its place while another window writes in it", async ({
  page,
  member,
}) => {
  await member.signIn();
  await openPage(page, member, TABLE);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await cell(other, "Italien").click();
  await expect(rows(page).nth(2).locator(".remote-cursor")).toHaveCount(1);

  const up = page.getByRole("menuitem", { name: "Nach oben verschieben" });
  const reason = page.getByText(/ schreibt gerade in dieser Zeile\.$/);
  await point(page, "Italien");
  await button(page, ROW).click();
  await expect(reason).toBeVisible();
  await expect(up).toBeDisabled();

  await cell(other, "Schweiz").click();
  await expect(reason).toHaveCount(0);
  await up.click();
  await expect
    .poll(() => columnOf(page, 0))
    .toEqual(["Region", "Italien", "Deutschland", "Schweiz"]);
});

test("keeps the plus of a wide table in sight while it scrolls", async ({
  page,
  member,
}) => {
  await member.signIn();
  const names = Array.from({ length: 14 }, (_, at) => `Spalte ${at + 1}`);
  await openPage(
    page,
    member,
    `| ${names.join(" | ")} |
| ${names.map(() => "---").join(" | ")} |
| ${names.map((_, at) => `Wert ${at + 1}`).join(" | ")} |
`,
  );
  const scroller = field(page).locator('[data-block="table"]');
  const plus = button(page, "Spalte hinzufügen");
  const expectAtEdge = () =>
    expect
      .poll(async () => {
        const { x, width } = (await scroller.boundingBox())!;
        return Math.round((await plus.boundingBox())!.x - x - width);
      })
      .toBe(4);
  await point(page, "Wert 2");
  await expectAtEdge();
  await scroller.evaluate((it) => void (it.scrollLeft = it.scrollWidth));
  await point(page, "Wert 14");
  await expectAtEdge();
  const center = async (element: Locator) =>
    Math.round((await middleOf(element)).x);
  await expect
    .poll(async () =>
      Math.abs(
        (await center(button(page, COLUMN))) -
          (await center(field(page).locator("th").last())),
      ),
    )
    .toBeLessThanOrEqual(1);

  await plus.click();
  await expect(field(page).locator("th")).toHaveCount(15);
  await page.keyboard.type("Neu");
  await expect(field(page).locator("th").last()).toHaveText("Neu");
  await expect(field(page).locator("th").last()).toBeInViewport();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  /** A finger from the middle of the element. In WebKit only the page itself hears of it. */
  async function pullDown(
    page: Page,
    browserName: string,
    from: Locator,
    way: number,
  ) {
    const { x, y } = await middleOf(from);
    const steps = [0.25, 0.5, 0.75, 1].map((part) => y + way * part);
    if (browserName === "chromium") {
      const session = await page.context().newCDPSession(page);
      const send = (type: string, ...touchPoints: { x: number; y: number }[]) =>
        session.send("Input.dispatchTouchEvent", {
          type: type as "touchStart",
          touchPoints,
        });
      await send("touchStart", { x, y });
      for (const step of steps) await send("touchMove", { x, y: step });
      return () => send("touchEnd");
    }
    const fire = (type: string, ...places: number[]) =>
      from.evaluate(
        (element, { type, x, places }) => {
          for (const clientY of places) {
            element.dispatchEvent(
              new PointerEvent(type, {
                ...{ bubbles: true, cancelable: true, isPrimary: true },
                ...{ pointerId: 7, pointerType: "touch", buttons: 1 },
                ...{ clientX: x, clientY },
              }),
            );
          }
        },
        { type, x, places },
      );
    await fire("pointerdown", y);
    await fire("pointermove", ...steps);
    return () => fire("pointerup", steps.at(-1)!);
  }

  test("shows handles and plus at the touched cell, large enough for a finger", async ({
    page,
    member,
    browserName,
  }) => {
    await member.signIn();
    const markdown = await openPage(
      page,
      member,
      `Davor.\n\n${TABLE}\nDanach.`,
    );
    await field(page).getByText("Davor.").tap();
    await expect(field(page)).toBeFocused();
    await expect(bar(page)).toHaveCount(0);
    await cell(page, "Italien").tap();
    await expect(button(page, ROW)).toBeVisible();
    for (const one of await bar(page).getByRole("button").all()) {
      const box = (await one.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }

    const plus = button(page, "Zeile hinzufügen");
    const lift = await pullDown(page, browserName, plus, await wayFor(page, 4));
    await expect(growth(page)).toHaveCount(4);
    await expect(rows(page)).toHaveCount(4);
    await lift();
    await expect(rows(page)).toHaveCount(8);
    const tools = page.getByRole("toolbar", { name: "Seite bearbeiten" });
    // Not a tap: so soon after the finger, Chromium takes it for the second half of a double tap.
    await tools.getByRole("button", { name: "Rückgängig" }).click();
    await expect(rows(page)).toHaveCount(4);

    await cell(page, "Italien").tap();
    await button(page, "Spalte hinzufügen").tap();
    await expect(field(page).locator("th")).toHaveCount(4);
    await cell(page, "Italien").tap();
    await button(page, ROW).tap();
    await page
      .getByRole("menu", { name: "Zeile" })
      .getByRole("menuitem", { name: "Zeile löschen" })
      .tap();
    await expect(rows(page)).toHaveCount(3);
    await expect(field(page)).toBeFocused();
    await expect.poll(markdown).toBe(`Davor.

| Region | Dauer | Kosten |  |
| --- | --- | --- | --- |
| Deutschland | drei Tage | sieben |  |
| Schweiz | sechs Tage | zwanzig |  |

Danach.
`);
  });
});
