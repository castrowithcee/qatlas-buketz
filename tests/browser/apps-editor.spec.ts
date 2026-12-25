import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { addStore, frame, free, partId, type Store } from "./apps";
import { expect, goTo, hydrated, reload, test } from "./fixtures";

/** Of a row with the gap below it, as long as nothing in it is higher. */
const ROW = 56;

const grid = (page: Page) => page.getByRole("application");
const block = (page: Page, name: string | RegExp) =>
  grid(page).getByRole("group", { name });
const added = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const saved = (page: Page) =>
  expect(page.locator("[data-save-state=saved]")).toBeVisible();
const nothingFound = (page: Page) =>
  page.getByRole("heading", { name: "Nicht gefunden" });

async function middleOf(element: Locator) {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
/** The width of a column with the gap beside it. */
const columnOf = async (page: Page) =>
  ((await grid(page).boundingBox())!.width + 12) / 12;

async function dragBy(page: Page, from: Locator, by: { x: number; y: number }) {
  const { x, y } = await middleOf(from);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by.x, y + by.y, { steps: 8 });
  await page.mouse.up();
}

const note = (y: number, text: string) => ({
  ...{ ...frame(0, y, 12, 1), type: "text", text },
});
const addNotes = (store: Store, ...texts: string[]) =>
  store.addApp("Lager", [
    free(
      "Heute",
      "layout-dashboard",
      texts.map((text, y) => note(y, text)),
    ),
  ]);

test("builds a page with the mouse, and leaves the published app alone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await member.signIn();
  const store = await addStore(page, member);
  await store.addView("wines", "Bestandsliste", "table", {
    fields: [store.field.maker, store.field.stock],
  });
  const app = await addNotes(store, "Ansprechpartnerin: Jana");
  await page.goto(`${app.path}/bearbeiten`);
  const entry = added(page, "Ansicht");
  await hydrated(entry);

  const from = await middleOf(entry);
  const area = (await grid(page).boundingBox())!;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2, area.y + 3 * ROW + 22, {
    steps: 8,
  });
  await expect(page.locator("[data-landing]")).toBeVisible();
  await expect(grid(page)).toHaveAttribute("data-dragging", "new");
  await page.mouse.up();
  await expect(grid(page)).not.toHaveAttribute("data-dragging");
  const view = block(page, /^Ansicht „Bestandsliste“/);
  await expect(view).toHaveAccessibleName(
    /, Spalte 1, Zeile 4, 12 breit, 6 hoch$/,
  );
  await expect(view).toBeFocused();
  // Its entries come as soon as it is stored.
  await expect(view).toContainText("Riesling vom Kalkstein");
  await saved(page);

  const column = await columnOf(page);
  await dragBy(page, view.locator("[data-grip=size]"), {
    ...{ x: -3 * column, y: 0 },
  });
  await expect(view).toHaveAccessibleName(
    /, Spalte 1, Zeile 4, 9 breit, 6 hoch$/,
  );
  await dragBy(page, view, { x: 3 * column, y: -2 * ROW });
  await expect(view).toHaveAccessibleName(
    /, Spalte 4, Zeile 2, 9 breit, 6 hoch$/,
  );
  await added(page, "Rückgängig").click();
  await expect(view).toHaveAccessibleName(/, Spalte 1, Zeile 4, 9 breit/);
  await added(page, "Wiederholen").click();
  await expect(view).toHaveAccessibleName(/, Spalte 4, Zeile 2, 9 breit/);
  await saved(page);

  await reload(page);
  await expect(view).toHaveAccessibleName(
    /, Spalte 4, Zeile 2, 9 breit, 6 hoch$/,
  );
  await expect(view).toContainText("Riesling vom Kalkstein");

  // Everything has its room beside each other, and on a phone there is only the way to the app.
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(added(page, "Ansicht")).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Einstellungen" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => {
      const main = document.querySelector("main")!;
      const { scrollWidth, clientWidth } = document.documentElement;
      return [scrollWidth - clientWidth, main.scrollWidth - main.clientWidth];
    }),
  ).toEqual([0, 0]);
  await page.setViewportSize({ width: 375, height: 740 });
  await expect(grid(page)).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Apps baust du am Rechner oder Tablet" }),
  ).toBeVisible();

  await goTo(page, app.path);
  await expect(page.getByText("Ansprechpartnerin: Jana")).toBeVisible();
  await expect(page.locator("[data-block]")).toHaveCount(1);
});

test("builds a page with the keyboard", async ({ page, member }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const store = await addStore(page, member);
  const wines = partId();
  const app = await store.addApp(
    "Lager",
    [
      {
        ...{ id: wines, name: "Weine", symbol: "wine", kind: "list" },
        ...{ tableId: store.table.wines, blocks: [] },
      },
    ],
    false,
  );
  await page.goto(`${app.path}/bearbeiten/${wines}`);
  const entry = added(page, "Feld");
  await hydrated(entry);
  await entry.focus();
  await page.keyboard.press("Enter");
  const field = block(page, /^Feld „Name“/);
  await expect(field).toBeFocused();
  await expect(field).toContainText("Riesling vom Kalkstein");
  await page.keyboard.press("ArrowRight");
  await expect(field).toHaveAccessibleName(
    /, Spalte 2, Zeile 1, 4 breit, 2 hoch$/,
  );
  await page.keyboard.press("Shift+ArrowRight");
  await expect(field).toHaveAccessibleName(/, Spalte 2, Zeile 1, 5 breit/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).toHaveAccessibleName(/, Spalte 2, Zeile 1, 4 breit/);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(field).toHaveAccessibleName(/, Spalte 2, Zeile 1, 5 breit/);
  await expect(field).toBeFocused();
  await saved(page);
  await reload(page);
  await expect(field).toHaveAccessibleName(
    /, Spalte 2, Zeile 1, 5 breit, 2 hoch$/,
  );
  // Another entry shows what the page looks like for it.
  const other = page.getByRole("button", { name: /^Barbera d’Asti/ });
  await hydrated(other);
  await other.click();
  await expect(field).toContainText("Barbera d’Asti");
  await field.focus();
  await page.keyboard.press("Delete");
  await expect(field).toHaveCount(0);
  await saved(page);
});

test("is not there for a member who does not manage the base", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addNotes(store, "Hinweis");
  await store.giveAccess(app, colleague.userId, "edit");
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(app.path);
    await expect(other.getByText("Hinweis")).toBeVisible();
    const invented = app.path.replace(app.id, randomUUID());
    for (const path of [app.path, invented]) {
      await other.goto(`${path}/bearbeiten`);
      await expect(nothingFound(other)).toBeVisible();
      await expect(grid(other)).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});

test.describe("on a tablet", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  /**
   * A finger from the middle of the element. In WebKit nothing but the page itself hears of it, so that whether it
   * would scroll is told by the element alone.
   */
  async function swipe(
    page: Page,
    browserName: string,
    from: Locator,
    down: number,
  ) {
    const { x, y } = await middleOf(from);
    const steps = [0.25, 0.5, 0.75, 1].map((part) => y + down * part);
    if (browserName === "chromium") {
      const session = await page.context().newCDPSession(page);
      const send = (type: string, ...touchPoints: { x: number; y: number }[]) =>
        session.send("Input.dispatchTouchEvent", {
          type: type as "touchStart",
          touchPoints,
        });
      await send("touchStart", { x, y });
      for (const step of steps) await send("touchMove", { x, y: step });
      await send("touchEnd");
      return;
    }
    await from.evaluate(
      (element, { x, y, steps }) => {
        const send = (type: string, clientY: number) =>
          element.dispatchEvent(
            new PointerEvent(type, {
              ...{ bubbles: true, cancelable: true, isPrimary: true },
              ...{ pointerId: 7, pointerType: "touch", buttons: 1 },
              ...{ clientX: x, clientY },
            }),
          );
        send("pointerdown", y);
        for (const step of steps) send("pointermove", step);
        send("pointerup", steps.at(-1)!);
      },
      { x, y, steps },
    );
  }
  const touchActionOf = (element: Locator) =>
    element.evaluate((node) =>
      CSS.supports("touch-action", "none")
        ? getComputedStyle(node).touchAction
        : null,
    );

  test("moves a block at its grip alone, and scrolls everywhere else", async ({
    page,
    member,
    browserName,
  }) => {
    await member.signIn();
    const store = await addStore(page, member);
    const app = await addNotes(
      store,
      ...Array.from({ length: 40 }, (_, n) => `Zeile ${n + 1}`),
    );
    await page.goto(`${app.path}/bearbeiten`);
    const first = block(page, /^Text „Zeile 1“/);
    await hydrated(first);
    const main = page.getByRole("main");
    const scrolled = () => main.evaluate(({ scrollTop }) => scrollTop);

    await first.tap();
    await expect(first).toHaveAttribute("aria-current", "true");
    const grip = first.locator("[data-grip=move]");
    const { width, height } = (await grip.boundingBox())!;
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    await swipe(page, browserName, grip, 3 * ROW);
    await expect(first).toHaveAccessibleName(/, Spalte 1, Zeile 4, /);
    expect(await scrolled()).toBe(0);
    expect([null, "none"]).toContain(await touchActionOf(grip));

    const other = block(page, /^Text „Zeile 12“/);
    const before = await other.getAttribute("aria-label");
    await swipe(page, browserName, other, -400);
    if (browserName === "chromium") {
      await expect.poll(scrolled).toBeGreaterThan(100);
    }
    expect(await touchActionOf(other)).not.toBe("none");
    await expect(other).toHaveAccessibleName(before!);
    await saved(page);
  });
});
