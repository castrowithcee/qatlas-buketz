import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { addStore, frame, free, partId, type Store } from "./apps";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";
import { chooseOption, typeOption } from "./choose-option";
import { saveMark } from "./save-mark";
import { RULE_COLUMNS, ruleValues } from "../integration/rule-samples";

/** Of a row with the gap below it, as long as nothing in it is higher. */
const ROW = 56;

const grid = (page: Page) => page.getByRole("application");
const block = (page: Page, name: string | RegExp) =>
  grid(page).getByRole("group", { name });
const added = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();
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
  await page.goto(`${app.inWorkspace}/bearbeiten`);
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
  await page.goto(`${app.inWorkspace}/bearbeiten/${wines}`);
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

/** By what somebody does who has a mouse, or nothing but a keyboard. */
const HANDS = {
  mouse: (page: Page) => ({
    press: (target: Locator) => target.click(),
    tick: (target: Locator) => target.check(),
    enter: (target: Locator, text: string) => target.fill(text),
    choose: chooseOption,
    submit: () =>
      page.getByRole("button", { name: "Anlegen", exact: true }).click(),
  }),
  keyboard: (page: Page) => {
    const at = async (target: Locator) => {
      await target.focus();
      await expect(target).toBeFocused();
    };
    return {
      press: async (target: Locator) => {
        await at(target);
        await page.keyboard.press("Enter");
      },
      tick: async (target: Locator) => {
        await at(target);
        await page.keyboard.press("Space");
        await expect(target).toBeChecked();
      },
      enter: async (target: Locator, text: string) => {
        await at(target);
        await page.keyboard.type(text);
      },
      choose: typeOption,
      submit: () => page.keyboard.press("Enter"),
    };
  },
};

for (const [hand, using] of Object.entries(HANDS)) {
  test(`begins the page of the wines in an app without pages, with the ${hand}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await member.signIn();
    const store = await addStore(page, member);
    const app = await store.addApp("Lager", [], false);
    await page.goto(`${app.inWorkspace}/bearbeiten`);
    const create = added(page, "Seite anlegen");
    await hydrated(create);
    const { press, tick, enter, choose, submit } = using(page);

    await press(create);
    const sheet = page.getByRole("dialog", { name: "Seite anlegen" });
    await enter(sheet.getByLabel("Name", { exact: true }), "Weine");
    await expect(
      sheet.getByRole("radio", { name: /^Liste mit Details/ }),
    ).toBeChecked();
    await submit();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/bearbeiten\/[a-z0-9]{12}$/);
    await saved(page);
    const settings = page.getByRole("complementary", {
      name: "Einstellungen",
    });
    // Filled with the fields of the table.
    const entry = page.getByRole("button", { name: /^Riesling vom Kalkstein/ });
    await expect(entry).toContainText("Weingut Sander");
    const name = block(page, /^Feld „Name“/);
    await expect(name).toContainText("Riesling vom Kalkstein");
    await expect(block(page, /^Feld „Weingut“/)).toContainText(
      "Weingut Sander",
    );
    await choose(settings.getByLabel("Zweite Zeile der Liste"), "Rebsorte");
    await saved(page);
    await expect(entry).not.toContainText("Weingut Sander");
    const other = page.getByRole("button", { name: /^Pinot Gris/ });
    await expect(other).toContainText("Grauburgunder");

    const large = settings.getByRole("checkbox", { name: "Groß anzeigen" });
    const editable = settings.getByRole("checkbox", {
      name: "In der App bearbeitbar",
    });
    const stock = block(page, /^Feld „Bestand“/);
    await press(stock);
    await expect(editable).not.toBeChecked();
    await tick(editable);
    await saved(page);

    await reload(page);
    await expect(name).toHaveAccessibleName(/, Spalte 5, Zeile 1, 8 breit/);
    await expect(stock).toHaveAccessibleName(/, Spalte 9, Zeile 3, /);
    await expect(other).toContainText("Grauburgunder");
    await hydrated(entry);
    await press(stock);
    await expect(editable).toBeChecked();
    await press(name);
    await expect(large).toBeChecked();
  });
}

test("shows a button in the chosen color the same in the editor and in the app", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await member.signIn();
  const store = await addStore(page, member);
  const [button, rule] = [randomUUID(), randomUUID()];
  const place = `'${member.workspace.id}', '${store.base}', '${store.table.wines}'`;
  sql(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${button}', ${place}, 'Nachbestellung', 'button', 7);
INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${button}', ${place}, 'Nachbestellen');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS})
  VALUES ('${rule}', '${member.workspace.id}', '${store.base}', '${member.userId}', ${ruleValues({ trigger: { type: "entry.button_pressed", tableId: store.table.wines, fieldId: button }, action: { type: "create_task", projectId: member.project.id, title: "Nachbestellen" } })});`);
  const { id: entryId } = await store.readEntry(
    "wines",
    "Riesling vom Kalkstein",
  );
  const app = await store.addApp("Lager", [
    free("Heute", "layout-dashboard", [
      {
        ...{ ...frame(0, 0, 4, 2), type: "button" },
        ...{ ruleId: rule, entryId, label: "Nachbestellen" },
      },
    ]),
  ]);
  await page.goto(`${app.inWorkspace}/bearbeiten`);
  const placed = block(page, /^Knopf/);
  await hydrated(placed);
  await placed.click();
  const settings = page.getByRole("complementary", { name: "Einstellungen" });
  await settings
    .getByRole("button", { name: "Farbe des Knopfs wählen" })
    .click();
  const colors = page.getByRole("dialog", { name: "Farbe des Knopfs" });
  const value = colors.getByRole("textbox", { name: "Farbwert" });
  await value.fill("#102a6b");
  await value.press("Enter");
  await page.keyboard.press("Escape");
  await saved(page);
  const inEditor = placed.locator("button", { hasText: "Nachbestellen" });
  const chosen = "rgb(16, 42, 107)";
  await expect(inEditor).toHaveCSS("background-color", chosen);

  const publish = added(page, "Veröffentlichen");
  await publish.click();
  const preview = page.getByRole("dialog", { name: "Veröffentlichen" });
  await preview.getByRole("button", { name: "Veröffentlichen" }).click();
  await expect(preview).toBeHidden();
  await goTo(page, app.path);
  const inApp = page.getByRole("button", { name: "Nachbestellen" });
  await expect(inApp).toHaveCSS("background-color", chosen);
  await page.setViewportSize({ width: 375, height: 740 });
  await expect(inApp).toHaveCSS("background-color", chosen);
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
    const invented = app.inWorkspace.replace(app.id, randomUUID());
    for (const path of [app.inWorkspace, invented]) {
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
    await page.goto(`${app.inWorkspace}/bearbeiten`);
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

/** What lies on each other in the head of the editor or beyond the window. */
const overlapsInHead = (page: Page) =>
  page
    .locator("header", {
      has: page.getByRole("link", { name: "Editor verlassen" }),
    })
    .evaluate((head) => {
      const parts = [
        ...head.querySelectorAll("a, h1, button, [data-publication]"),
      ]
        .map((part) => ({
          name: part.getAttribute("aria-label") ?? part.textContent ?? "",
          box: part.getBoundingClientRect(),
        }))
        .filter(({ box }) => box.width > 0)
        .sort((a, b) => a.box.left - b.box.left);
      return parts.flatMap(({ name, box }, index) => {
        const next = parts[index + 1]?.box.left ?? window.innerWidth;
        return box.right > next + 1 ? [name] : [];
      });
    });

test("goes from the tab of the base to a published app, and back to an earlier version", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await member.signIn();
  const store = await addStore(page, member);
  const tab = `/workspaces/${member.workspace.id}/bases/${store.base}/apps`;
  await page.goto(tab);
  const create = added(page, "App");
  await hydrated(create);
  await create.click();
  const form = page.getByRole("dialog", { name: "App anlegen" });
  await form.getByLabel("Name", { exact: true }).fill("Weinliste");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/\/apps\/[0-9a-f-]{36}\/bearbeiten$/);
  const editor = new URL(page.url()).pathname;
  const app = {
    path: editor.replace(/\/bearbeiten$/, ""),
    id: editor.split("/").at(-2)!,
  };

  const createPage = added(page, "Seite anlegen");
  await hydrated(createPage);
  await createPage.click();
  const sheet = page.getByRole("dialog", { name: "Seite anlegen" });
  await sheet.getByLabel("Name", { exact: true }).fill("Weine");
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(block(page, /^Feld „Name“/)).toBeVisible();
  await saved(page);

  // Nothing of the head lies on something else, also with text of twice the size.
  for (const [width, size] of [
    [1280, "100%"],
    [1024, "100%"],
    [820, "100%"],
    [1280, "200%"],
    [1024, "200%"],
  ] as const) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = value;
    }, size);
    await expect
      .poll(() => overlapsInHead(page), { message: `${width} at ${size}` })
      .toEqual([]);
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await page.setViewportSize({ width: 1280, height: 1000 });

  const pageId = page.url().split("/bearbeiten/")[1]!;
  await added(page, "Ansehen").click();
  await expect(page).toHaveURL(`${app.path}/entwurf/${pageId}`);
  await expect(page.getByText("Entwurf, nur für Verwalter")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Riesling vom Kalkstein" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Zurück zum Editor" }).click();
  await expect(grid(page)).toBeVisible();

  await store.giveAccess(app, colleague.userId, "view");
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const guest = await context.newPage();
    await guest.goto(app.path);
    await expect(nothingFound(guest)).toBeVisible();

    const publish = added(page, "Veröffentlichen");
    await hydrated(publish);
    await publish.click();
    const preview = page.getByRole("dialog", { name: "Veröffentlichen" });
    await expect(preview).toContainText("Name für alle mit Zugang");
    await preview.getByRole("button", { name: "Veröffentlichen" }).click();
    await expect(preview).toBeHidden();
    await expect(page.locator("[data-publication]")).toHaveText(
      "Veröffentlicht",
    );
    await goTo(guest, app.path);
    await expect(
      guest.getByText("Riesling vom Kalkstein").last(),
    ).toBeVisible();
    // Who does not manage the base gets no way into the editor and no draft.
    await expect(guest.getByRole("link", { name: "Bearbeiten" })).toHaveCount(
      0,
    );
    await goTo(guest, `${app.path}/entwurf`);
    await expect(nothingFound(guest)).toBeVisible();

    await added(page, "Text").click();
    await expect(block(page, /^Text/)).toBeVisible();
    await saved(page);
    await expect(page.locator("[data-publication]")).toHaveText(
      "Änderungen nicht veröffentlicht",
    );
    await added(page, "Weitere Aktionen").click();
    await page.getByRole("menuitem", { name: "Frühere Fassungen" }).click();
    const versions = page.getByRole("dialog");
    await versions.getByRole("button", { name: /Fassung 1$/ }).click();
    await versions
      .getByRole("button", { name: "Als Entwurf zurückholen" })
      .click();
    await page
      .getByRole("button", { name: "Zurückholen", exact: true })
      .click();
    await expect(block(page, /^Text/)).toHaveCount(0);
    await added(page, "Rückgängig").click();
    await expect(block(page, /^Text/)).toBeVisible();
  } finally {
    await context.close();
  }

  // From the list and from the open app.
  await goTo(page, tab);
  const actions = added(page, "Aktionen für Weinliste");
  await hydrated(actions);
  await actions.click();
  await page.getByRole("menuitem", { name: "Bearbeiten" }).click();
  await expect(grid(page)).toBeVisible();
  await goTo(page, app.path);
  await page.getByRole("link", { name: "Bearbeiten" }).click();
  await expect(grid(page)).toBeVisible();
});
