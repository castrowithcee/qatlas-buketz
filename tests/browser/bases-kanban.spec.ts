import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { psql } from "../integration/stack";
import {
  expect,
  goTo,
  hydrated,
  openBeside,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";

/**
 * A base with a table of wines, whose fields are the name, "Preis" and "Art" with the options "Rot", "Weiß",
 * "Rosé" and the deactivated "Orange".
 */
function addTable({ userId, workspace }: Member) {
  const [base, table, name, price, kind] = Array.from({ length: 5 }, () =>
    randomUUID(),
  ) as [string, string, string, string, string];
  const option = {
    Rot: randomUUID(),
    Weiß: randomUUID(),
    Rosé: randomUUID(),
    Orange: randomUUID(),
  };
  const place = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${name}', ${place}, 'Name', 'text', 1, NULL),
  ('${price}', ${place}, 'Preis', 'number', 2, 'plain'),
  ('${kind}', ${place}, 'Art', 'single_select', 3, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position, active) VALUES
  ${Object.entries(option)
    .map(
      ([label, id], n) =>
        `('${id}', ${place}, '${kind}', '${label}', 'red', ${n + 1}, ${label !== "Orange"})`,
    )
    .join(",")};`);
  let count = 0;
  const made = {
    path: `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`,
    board: "",
    price,
    /** Adds so many wines of this kind behind the others: "Wein 1" and so on. */
    add(label: keyof typeof option | null, wines = 1) {
      sql(`INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT ${place}, jsonb_build_object('${name}', 'Wein ' || n, '${price}', n)${label ? ` || '{"${kind}": "${option[label]}"}'` : ""}, n
    FROM generate_series(${count + 1}, ${count + wines}) n;`);
      count += wines;
    },
    removeField() {
      sql(`DELETE FROM app.base_field WHERE id = '${kind}';`);
    },
    /** The names of all wines in the order of the table. */
    order: () =>
      psql(
        "postgres",
        `SELECT string_agg(doc ->> '${name}', ', ' ORDER BY position, id) FROM app.base_entry WHERE table_id = '${table}'`,
      ),
  };
  made.board = `${made.path}?darstellung=kanban&gruppe=${kind}`;
  return made;
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const menu = (page: Page) => page.locator("[popover]:popover-open");
const item = (page: Page, name: string, group?: string) =>
  (group ? menu(page).getByRole("group", { name: group }) : menu(page))
    .locator("[role^=menuitem]")
    .filter({ hasText: new RegExp(`^${name}$`) });
/** A column with the number that its heading tells. */
const column = (page: Page, name: string, count: number) =>
  page.getByRole("region", { name: `${name} ${count}`, exact: true });
const cards = (inside: Page | Locator) => inside.locator("[data-card]");
const card = (page: Page, name: string) =>
  cards(page).getByRole("link", { name: new RegExp(`^${name}\\b`) });
/** What stands in a column, in its order. */
const expectIn = (page: Page, name: string, wines: string[]) =>
  expect(
    cards(column(page, name, wines.length)).locator("a > span > :first-child"),
  ).toHaveText(wines);
const undo = (page: Page) => button(page, "Rückgängig").first();
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** Holds a card over a point, given from the top left corner of an element. */
async function dragOver(
  page: Page,
  name: string,
  target: Locator,
  { x, y }: { x: number; y: number },
) {
  const own = card(page, name);
  await hydrated(own);
  const from = (await own.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(to.x + x, to.y + y + 4, { steps: 8 });
  await page.mouse.move(to.x + x, to.y + y, { steps: 2 });
}
async function dragTo(...drag: Parameters<typeof dragOver>) {
  await dragOver(...drag);
  await drag[0].mouse.up();
}

test("saves a board and shows it again", async ({ page, member }) => {
  const table = addTable(member);
  table.add("Rot", 2);
  table.add("Weiß");
  table.add(null);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(table.path);
  const add = button(page, "Neue Ansicht");
  await hydrated(add);
  await add.click();
  await item(page, "Kanban").click();
  const name = page.getByRole("textbox", { name: "Name der Ansicht" });
  await expect(name).toBeFocused();
  await name.fill("Nach Art");
  await name.press("Enter");
  await expect(name).toBeHidden();

  // The first field for columns is taken, and an option without entries has a column, too.
  await expectIn(page, "Rot", ["Wein 1", "Wein 2"]);
  await expectIn(page, "Weiß", ["Wein 3"]);
  await expectIn(page, "Rosé", []);
  await expectIn(page, "Ohne Art", ["Wein 4"]);
  await expect(page.getByRole("region", { name: /Orange/ })).toHaveCount(0);
  await expect(card(page, "Wein 1")).toHaveText("Wein 1Preis: 1");
  await button(page, "Anzeige").click();
  await expect(item(page, "Art", "Spalten nach")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await item(page, "Preis", "Felder zeigen").click();
  await item(page, "Absteigend", "Reihenfolge der Spalten").click();
  await page.keyboard.press("Escape");
  const expectAsChosen = async () => {
    await expect(card(page, "Wein 1")).toHaveText("Wein 1");
    await expect(page.getByRole("heading", { level: 3 })).toHaveText([
      "Rosé 0",
      "Weiß 1",
      "Rot 2",
      "Ohne Art 1",
    ]);
  };
  await expectAsChosen();
  // With it come the views as they are after the renaming.
  await expect(page).toHaveURL(/[?&]felder=/);
  await button(page, "Speichern").click();
  await expect(page.getByText("Ansicht „Nach Art“ gespeichert.")).toBeVisible();
  await reload(page);
  await expectAsChosen();
  await expect(button(page, "Speichern")).toHaveCount(0);

  await card(page, "Wein 3").click();
  await expect(page.getByRole("dialog", { name: "Wein 3" })).toBeVisible();
});

test("drags a card to another column and within its own, and takes it back", async ({
  page,
  member,
}) => {
  const table = addTable(member);
  table.add("Rot", 3);
  table.add("Weiß", 2);
  await page.setViewportSize({ width: 1600, height: 800 });
  await member.signIn();
  await page.goto(table.board);

  await dragOver(page, "Wein 1", card(page, "Wein 5"), { x: 40, y: 4 });
  await expect(page.locator("[data-drag-line]")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expectIn(page, "Rot", ["Wein 1", "Wein 2", "Wein 3"]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await dragTo(page, "Wein 1", card(page, "Wein 5"), { x: 40, y: 4 });
  await expect(page.getByText("„Wein 1“ liegt jetzt in „Weiß“.")).toBeVisible();
  await expectIn(page, "Weiß", ["Wein 4", "Wein 1", "Wein 5"]);
  await expectIn(page, "Rot", ["Wein 2", "Wein 3"]);
  expect(table.order()).toBe("Wein 2, Wein 3, Wein 4, Wein 1, Wein 5");
  await undo(page).click();
  await expectIn(page, "Rot", ["Wein 1", "Wein 2", "Wein 3"]);
  await expectIn(page, "Weiß", ["Wein 4", "Wein 5"]);
  expect(table.order()).toBe("Wein 1, Wein 2, Wein 3, Wein 4, Wein 5");

  const last = card(page, "Wein 3");
  const { height } = (await last.boundingBox())!;
  await dragTo(page, "Wein 1", last, { x: 40, y: height - 4 });
  await expectIn(page, "Rot", ["Wein 2", "Wein 3", "Wein 1"]);
  // An empty column takes it as well.
  await dragTo(page, "Wein 2", column(page, "Ohne Art", 0), { x: 40, y: 60 });
  await expectIn(page, "Ohne Art", ["Wein 2"]);

  // A sorting has the say about the order, only the column can be changed.
  await goTo(page, `${table.board}&sortierung=${table.price}:ab`);
  await expectIn(page, "Rot", ["Wein 3", "Wein 1"]);
  await dragOver(page, "Wein 3", card(page, "Wein 1"), { x: 40, y: 30 });
  await expect(page.locator("[data-drag-line]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await dragTo(page, "Wein 3", card(page, "Wein 4"), { x: 40, y: 30 });
  await expectIn(page, "Weiß", ["Wein 5", "Wein 4", "Wein 3"]);
});

test("moves a card through its menu, by keyboard alone", async ({
  page,
  member,
}) => {
  const table = addTable(member);
  table.add("Rot", 3);
  table.add("Weiß");
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(table.board);
  const first = card(page, "Wein 1");
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(card(page, "Wein 4")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("End");
  await expect(card(page, "Wein 3")).toBeFocused();
  await page.keyboard.press("Tab");
  const actions = button(page, "Aktionen für Wein 3");
  await expect(actions).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(item(page, "Nach unten")).toBeDisabled();
  await item(page, "Nach oben").focus();
  await page.keyboard.press("Enter");
  await expectIn(page, "Rot", ["Wein 1", "Wein 3", "Wein 2"]);
  await expect(actions).toBeFocused();

  await page.keyboard.press("Enter");
  await item(page, "Verschieben nach …").focus();
  await page.keyboard.press("Enter");
  await expect(item(page, "Rot")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expectIn(page, "Weiß", ["Wein 3", "Wein 4"]);
  await expect(actions).toBeFocused();
  await expect(actions).toBeInViewport();
});

test("adds an entry in a column and only takes out of a deactivated one", async ({
  page,
  member,
}) => {
  const table = addTable(member);
  table.add("Rot");
  table.add("Orange", 2);
  await page.setViewportSize({ width: 1600, height: 800 });
  await member.signIn();
  await page.goto(table.board);
  const add = button(page, "Eintrag in „Rosé“ anlegen");
  await hydrated(add);
  await add.click();
  const sheet = page.getByRole("dialog", { name: "Neuer Eintrag" });
  await expect(sheet).toContainText("Aus der Ansicht übernommen: Art: Rosé");
  await sheet.getByRole("textbox").fill("Neuer");
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expectIn(page, "Rosé", ["Neuer"]);
  await expect(card(page, "Neuer")).toBeFocused();

  const old = column(page, "Orange (deaktiviert)", 2);
  await expect(old).toBeVisible();
  await expect(old.getByRole("button", { name: /anlegen$/ })).toHaveCount(0);
  await dragOver(page, "Wein 1", card(page, "Wein 2"), { x: 40, y: 30 });
  await expect(page.locator("[data-drag-line]")).toHaveCount(0);
  await page.mouse.up();
  await expectIn(page, "Rot", ["Wein 1"]);
  await dragTo(page, "Wein 2", column(page, "Weiß", 0), { x: 40, y: 60 });
  await expectIn(page, "Weiß", ["Wein 2"]);
  await dragTo(page, "Wein 3", column(page, "Ohne Art", 0), { x: 40, y: 60 });
  await expectIn(page, "Ohne Art", ["Wein 3"]);
  await expect(page.getByRole("region", { name: /Orange/ })).toHaveCount(0);
});

test("tells the second of two who drag the same card", async ({
  page,
  member,
}) => {
  const table = addTable(member);
  table.add("Rot", 2);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(table.board);
  const other = await openBeside(page, table.board);
  await hydrated(card(other, "Wein 1"));
  // The other window does not learn of the first change in time.
  let isCut = true;
  await other.route(/\/eintraege\?/, (route) =>
    isCut ? route.abort() : route.continue(),
  );
  await page.bringToFront();
  await dragTo(page, "Wein 1", column(page, "Weiß", 0), { x: 40, y: 60 });
  await expectIn(page, "Weiß", ["Wein 1"]);

  await other.bringToFront();
  await expect(
    other.getByText(/^Nicht alle Einträge wurden geladen/),
  ).toBeVisible();
  await dragOver(other, "Wein 1", column(other, "Rosé", 0), { x: 40, y: 60 });
  isCut = false;
  await other.mouse.up();
  await expect(
    other.getByText("Hier wurde inzwischen etwas anderes gespeichert."),
  ).toBeVisible();
  await expectIn(other, "Weiß", ["Wein 1"]);
  await expectIn(other, "Rosé", []);
  await expect(undo(other)).toHaveCount(0);
  // What is on the way of the one is seen by the other.
  await dragTo(other, "Wein 2", column(other, "Rosé", 0), { x: 40, y: 60 });
  await expectIn(other, "Rosé", ["Wein 2"]);
  await expectIn(page, "Rosé", ["Wein 2"]);
});

test("draws the cards in sight alone, down to the last of 5,000 in a column", async ({
  page,
  member,
}) => {
  const table = addTable(member);
  table.add("Rot", 5_000);
  table.add("Weiß");
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(table.board);
  const red = column(page, "Rot", 5_000);
  const first = card(page, "Wein 1");
  await hydrated(first);
  const list = red.getByRole("list");
  // As high as all of them, so that nothing moves when the others come.
  const isFull = () =>
    list.evaluate((all) => {
      const { height } = all
        .querySelector("[data-card]")!
        .getBoundingClientRect();
      return Math.abs(all.getBoundingClientRect().height - 5_000 * height) < 50;
    });
  await expect.poll(isFull).toBe(true);
  await first.focus();
  await page.keyboard.press("End");
  const last = red.locator('[data-line="4999"]');
  await expect(last).toContainText("Wein 5000");
  await expect(last).toBeInViewport();
  expect(await cards(red).count()).toBeLessThanOrEqual(60);
  expect(await isFull()).toBe(true);
  // The column beside it stays where it is.
  await expect(card(page, "Wein 5001")).toBeInViewport();
  await button(page, "Aktionen für Wein 5000").click();
  await item(page, "Nach oben").click();
  await expect(red.locator('[data-line="4998"]')).toContainText("Wein 5000");
  await card(page, "Wein 5000").focus();
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport();
});

test("says what a table without a field for columns lacks", async ({
  page,
  member,
}) => {
  const table = addTable(member);
  table.add("Rot");
  table.removeField();
  await member.signIn();
  await page.goto(table.path);
  const display = button(page, "Anzeige");
  await hydrated(display);
  await display.click();
  await item(page, "Kanban", "Darstellung").click();
  await expect(page.getByText("Für ein Kanban fehlt ein Feld")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, /speichern/i)).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 760 },
    isMobile: true,
    hasTouch: true,
  });

  test("goes from column to column and moves a card, with large text as well", async ({
    page,
    member,
  }) => {
    const table = addTable(member);
    table.add("Rot", 30);
    table.add("Weiß", 2);
    await page.addInitScript(() => {
      const log: string[] = [];
      Object.assign(window, { eventLog: log });
      for (const type of [
        "pointermove",
        "pointerdown",
        "pointerleave",
        "touchstart",
        "mousemove",
        "click",
        "scroll",
        "keydown",
      ]) {
        document.addEventListener(
          type,
          (event) => {
            const at = event as PointerEvent;
            const on = event.target as HTMLElement;
            log.push(
              `${Date.now() % 1_000_000} ${type} ${at.pointerType ?? ""} ${at.clientX},${at.clientY} by ${at.movementX},${at.movementY} ${on.tagName ?? "document"} ${(on.textContent ?? "").slice(0, 25)}`,
            );
          },
          { capture: true, passive: true },
        );
      }
    });
    await member.signIn();
    await page.goto(table.board);
    const actions = button(page, "Aktionen für Wein 1");
    await hydrated(actions);
    await expect(card(page, "Wein 1")).toBeInViewport();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const add = button(page, "Eintrag in „Rot“ anlegen");
    for (const target of [actions, add]) {
      const { width, height } = (await target.boundingBox())!;
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    }
    await actions.tap();
    await item(page, "Verschieben nach …").tap();
    await item(page, "Weiß").tap();
    await expect(
      page.getByText("„Wein 1“ liegt jetzt in „Weiß“."),
    ).toBeVisible();
    await expect(card(page, "Wein 1")).toBeInViewport();
    await expectIn(page, "Weiß", ["Wein 1", "Wein 31", "Wein 32"]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await button(page, "Anzeige").tap();
    await menu(page)
      .getByRole("group", { name: "Zur Spalte" })
      .getByRole("menuitem", { name: /^Rot/ })
      .tap();
    await expect(card(page, "Wein 2")).toBeInViewport();

    await page.addStyleTag({ content: "html { font-size: 200% }" });
    await expect.poll(() => overflow(page)).toBeLessThanOrEqual(0);
    const look = async (when: string) =>
      console.log(
        `PROBE ${when}: ${JSON.stringify(
          await page.evaluate(() => {
            const seen = window as unknown as {
              eventLog: string[];
              noticeProbe: () => unknown;
            };
            const link = [
              ...document.querySelectorAll<HTMLElement>("[data-card] a"),
            ].find((one) => one.textContent?.startsWith("Wein 2"))!;
            const box = link.getBoundingClientRect();
            const top = document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            return {
              now: Date.now() % 1_000_000,
              probe: seen.noticeProbe(),
              box: [box.x, box.y, box.width, box.height].map(Math.round),
              view: [innerWidth, innerHeight, scrollX, scrollY],
              top:
                top &&
                `${top.tagName} ${top.className} ${top.textContent?.slice(0, 60)}`,
              isLink: !!top && link.contains(top),
              hover: matchMedia("(hover: hover)").matches,
              log: seen.eventLog.slice(-25),
            };
          }),
          null,
          1,
        )}`,
      );
    const since = Date.now();
    try {
      await card(page, "Wein 2").tap({ timeout: 20_000 });
      console.log(`PROBE tapped after ${Date.now() - since} ms`);
    } catch (error) {
      console.log(`PROBE tap failed: ${String(error).slice(0, 3_000)}`);
      await look("blocked");
      await page.waitForTimeout(3_000);
      await look("still blocked");
      throw error;
    }
    await expect(page.getByRole("dialog", { name: "Wein 2" })).toBeVisible();
  });

  test("lets the message go after the last tap", async ({ page, member }) => {
    const table = addTable(member);
    table.add("Rot", 30);
    table.add("Weiß", 2);
    await member.signIn();
    await page.goto(table.board);
    const actions = button(page, "Aktionen für Wein 1");
    await hydrated(actions);
    await actions.tap();
    await item(page, "Verschieben nach …").tap();
    await item(page, "Weiß").tap();
    const message = page.getByText("„Wein 1“ liegt jetzt in „Weiß“.");
    await expect(message).toBeVisible();
    const since = Date.now();
    try {
      await expect(message).toBeHidden({ timeout: 15_000 });
      console.log(`PROBE gone after ${Date.now() - since} ms`);
    } catch (error) {
      console.log(
        `PROBE stays: ${JSON.stringify(await page.evaluate(() => (window as unknown as { noticeProbe: () => unknown }).noticeProbe()))}`,
      );
      throw error;
    }
  });
});
