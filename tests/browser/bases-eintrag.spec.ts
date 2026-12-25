import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, hydrated, openBeside, reload, sql, test } from "./fixtures";

type Owner = { userId: string; workspace: { id: string; name: string } };

/** A base the account may edit, with a table of entries that have a name and a place, in their order. */
function addBase(
  { userId, workspace }: Owner,
  entries: { name: string; place: string }[],
  role = "project_editor",
) {
  const [base, table, name, place] = Array.from({ length: 4 }, () =>
    randomUUID(),
  ) as [string, string, string, string];
  const ids = entries.map(() => randomUUID());
  const at = `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager ${workspace.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${role}'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES
  ('${name}', ${at}, 'Name', 'text', 1), ('${place}', ${at}, 'Ort', 'text', 2);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${entries.map((entry, n) => `('${ids[n]}', ${at}, '${JSON.stringify({ [name]: entry.name, [place]: entry.place })}', ${n + 1})`).join(",")};`);
  const path = `/workspaces/${workspace.id}/bases/${base}/tabellen/${table}`;
  return {
    path,
    ids,
    /** The table with the entries of one place alone. */
    filtered: (text: string) =>
      `${path}?filter=${encodeURIComponent(JSON.stringify(["all", [place, "contains", text]]))}`,
    address: (n: number) => `${path}?eintrag=${ids[n]}`,
    nameCell: (page: Page, n: number) =>
      page.getByRole("table").locator(`[data-cell="${ids[n]}:${name}"]`),
    /** As somebody else would. */
    async remove(page: Page, n: number) {
      const response = await page.request.delete(
        `/api/v1/bases/${base}/tables/${table}/entries/${ids[n]}`,
        {
          headers: {
            Origin: baseUrl,
            "If-Match": "1",
            "Idempotency-Key": randomUUID(),
          },
        },
      );
      expect(response.status(), await response.text()).toBe(200);
    },
    /** The field for the place, as somebody else would. */
    async renamePlace(page: Page, to: string) {
      const response = await page.request.patch(
        `/api/v1/bases/${base}/tables/${table}/fields/${place}`,
        {
          headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
          data: { version: 1, name: to },
        },
      );
      expect(response.status(), await response.text()).toBe(200);
    },
    description: (n: number) =>
      psql(
        "postgres",
        `SELECT text FROM app.base_entry_description WHERE entry_id = '${ids[n]}'`,
      ),
  };
}

const entryOf = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true });
/** A text of the entry, once it can be written in. */
async function editorOf(scope: Locator, name: string) {
  const field = scope.getByRole("textbox", { name, exact: true });
  await expect(field).toHaveAttribute("contenteditable", "true");
  return field;
}
const commentIn = (scope: Locator, text: string) =>
  scope.getByRole("listitem").filter({ hasText: text });

async function openByName(page: Page, cell: Locator) {
  await hydrated(cell);
  await cell.click();
}
async function changePlace(page: Page, entry: Locator, text: string) {
  await button(entry, /^Ort /).click();
  const input = page
    .getByRole("dialog", { name: /^Ort von / })
    .getByRole("textbox");
  await expect(input).toBeFocused();
  await input.fill(text);
  await page.keyboard.press("Enter");
  await expect(input).toBeHidden();
  await expect(button(entry, /^Ort /)).toContainText(text);
}

test("changes a value and the description without a button, and has both after a reload", async ({
  page,
  member,
}) => {
  const base = addBase(member, [{ name: "Bohrer", place: "Halle" }]);
  await member.signIn();
  await page.goto(base.path);
  await openByName(page, base.nameCell(page, 0));
  const entry = entryOf(page, "Bohrer");
  await expect(page).toHaveURL(new RegExp(`eintrag=${base.ids[0]}$`));
  await changePlace(page, entry, "Keller");
  const text = await editorOf(entry, "Beschreibung");
  await text.focus();
  await page.keyboard.type("Zwei Akkus liegen bei.");
  await expect.poll(() => base.description(0)).toBe("Zwei Akkus liegen bei.");

  await reload(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Bohrer" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button(main, /^Ort /)).toContainText("Keller");
  await expect(await editorOf(main, "Beschreibung")).toHaveText(
    "Zwei Akkus liegen bei.",
  );
});

test("changes how an entry is shown in the middle of writing", async ({
  page,
  member,
}) => {
  const base = addBase(member, [{ name: "Bohrer", place: "Halle" }]);
  await member.signIn();
  await page.goto(base.path);
  await openByName(page, base.nameCell(page, 0));
  const entry = entryOf(page, "Bohrer");
  await expect(entry).toHaveAttribute("data-open-as", "side");
  const text = await editorOf(entry, "Beschreibung");
  await text.focus();
  await page.keyboard.type("Anfang Ende");
  for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowLeft");
  const entries = await page.evaluate(() => window.history.length);
  for (const [name, shape, word] of [
    ["Pop-up", "popup", "zwei "],
    ["Vollseite", "whole", "drei "],
    ["Seitenleiste", "side", "vier "],
  ] as const) {
    await button(entry, "Öffnen als").click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(entry).toHaveAttribute("data-open-as", shape);
    await text.focus();
    await page.keyboard.type(word);
    await expect(text).toContainText(word);
  }
  await expect(text).toHaveText("Anfang zwei drei vier Ende");
  expect(await page.evaluate(() => window.history.length)).toBe(entries);
  await expect
    .poll(() => base.description(0))
    .toBe("Anfang zwei drei vier Ende");
});

test("gives the view back as it was, with Escape and by going back", async ({
  page,
  member,
}) => {
  const base = addBase(
    member,
    Array.from({ length: 70 }, (_, n) => ({
      name: `Gerät ${n}`,
      place: n < 60 ? "Halle" : "Keller",
    })),
  );
  await member.signIn();
  await page.goto(base.filtered("Halle"));
  const first = base.nameCell(page, 0);
  const last = base.nameCell(page, 59);
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Home");
  await expect(last).toBeFocused();
  const scrolled = () =>
    page
      .getByRole("table")
      .evaluate((table) => Math.round(table.parentElement!.scrollTop));
  await expect.poll(scrolled).toBeGreaterThan(0);
  const place = await scrolled();
  for (const leave of [
    () => page.keyboard.press("Escape"),
    () => page.goBack(),
  ]) {
    await page.keyboard.press("Enter");
    await expect(entryOf(page, "Gerät 59")).toBeVisible();
    await leave();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\?filter=[^&]+$/);
    await expect(last).toBeFocused();
    expect(await scrolled()).toBe(place);
    await expect(page.getByText("60 Einträge", { exact: true })).toBeVisible();
  }
});

test("goes from entry to entry by keyboard, also from one that is out of the filter", async ({
  page,
  member,
}) => {
  const base = addBase(
    member,
    ["Bohrer", "Fräse", "Säge"].map((name) => ({ name, place: "Halle" })),
  );
  await member.signIn();
  await page.goto(base.filtered("Halle"));
  const first = base.nameCell(page, 0);
  await hydrated(first);
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(entryOf(page, "Bohrer")).toBeVisible();
  await page.keyboard.press("Alt+ArrowDown");
  const entry = entryOf(page, "Fräse");
  await expect(entry).toBeVisible();

  await changePlace(page, entry, "Keller");
  await expect(base.nameCell(page, 1)).toHaveCount(0);
  await expect(entry).toBeVisible();
  await expect(button(entry, /^Ort /)).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(entryOf(page, "Säge")).toBeVisible();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(entryOf(page, "Bohrer")).toBeVisible();
  // One way back, however many there were.
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(base.nameCell(page, 0)).toBeVisible();
});

test("takes a file and a comment, which stand elsewhere at once", async ({
  page,
  member,
}) => {
  const base = addBase(member, [
    { name: "Bohrer", place: "Halle" },
    { name: "Säge", place: "Halle" },
  ]);
  await member.signIn();
  await page.goto(base.path);
  const other = await openBeside(page, base.address(0));
  const there = other.getByRole("main");
  await expect(there.getByText("Noch keine Kommentare.")).toBeVisible();

  await openByName(page, base.nameCell(page, 0));
  const entry = entryOf(page, "Bohrer");
  await entry.getByLabel("Dateien zum Hochladen").setInputFiles({
    name: "rechnung.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Eine Rechnung"),
  });
  const name = { name: "rechnung.txt", exact: true };
  await expect(entry.getByRole("link", name)).toBeVisible();
  await (await editorOf(entry, "Neuer Kommentar")).fill("Ist bezahlt.");
  await button(entry, "Senden").click();
  await expect(commentIn(entry, "Ist bezahlt.")).toBeVisible();
  await expect(await editorOf(entry, "Neuer Kommentar")).toHaveText("");

  await expect(there.getByRole("link", name)).toBeVisible();
  await expect(commentIn(there, "Ist bezahlt.")).toBeVisible();

  // The next entry has none of them.
  await button(entry, "Nächster Eintrag").click();
  const next = entryOf(page, "Säge");
  await expect(next.getByText("Noch keine Kommentare.")).toBeVisible();
  await expect(next.getByText("Noch keine Anhänge.")).toBeVisible();
  await expect(next.getByRole("link", name)).toHaveCount(0);
});

test("goes on beside the table while that is being read again", async ({
  page,
  member,
}) => {
  const base = addBase(
    member,
    [
      { name: "Bohrer", place: "Halle" },
      { name: "Säge", place: "Halle" },
    ],
    "project_manager",
  );
  await member.signIn();
  await page.goto(base.path);
  await openByName(page, base.nameCell(page, 0));
  const entry = entryOf(page, "Bohrer");
  await expect(entry.getByText("Noch keine Kommentare.")).toBeVisible();

  const held: (() => Promise<void>)[] = [];
  let isHeld = true;
  await page.route(/[?&]eintrag=/, async (route) => {
    const { rsc } = route.request().headers();
    if (!rsc || !isHeld) return route.continue();
    held.push(() => route.continue());
  });
  await base.renamePlace(page, "Standort");
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await button(entry, "Nächster Eintrag").click();
  const next = entryOf(page, "Säge");
  await expect(next.getByText("Noch keine Kommentare.")).toBeVisible();
  isHeld = false;
  for (const release of held) await release();

  await expect(button(next, /^Standort /)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`eintrag=${base.ids[1]}$`));
});

test("keeps an entry that somebody deletes to be read, with what was written", async ({
  page,
  member,
}) => {
  const base = addBase(member, [{ name: "Bohrer", place: "Halle" }]);
  await member.signIn();
  await page.goto(base.path);
  await openByName(page, base.nameCell(page, 0));
  const entry = entryOf(page, "Bohrer");
  const comment = await editorOf(entry, "Neuer Kommentar");
  await comment.fill("Halb fertig");
  await expect(button(entry, "Datei hochladen")).toBeVisible();

  await base.remove(page, 0);
  await expect(entry.getByText("Dieser Eintrag wurde gelöscht.")).toBeVisible();
  await expect(comment).toHaveAttribute("contenteditable", "false");
  await expect(comment).toHaveText("Halb fertig");
  await expect(button(entry, "Senden")).toBeDisabled();
  await expect(button(entry, "Datei hochladen")).toHaveCount(0);
  await expect(button(entry, "Aktionen")).toHaveCount(0);

  await button(entry, "Wiederherstellen").click();
  await expect(comment).toHaveAttribute("contenteditable", "true");
  await button(entry, "Senden").click();
  await expect(commentIn(entry, "Halb fertig")).toBeVisible();
  await expect(base.nameCell(page, 0)).toBeVisible();
});

test("tells nothing of an entry to somebody without access to its base", async ({
  page,
  member,
  colleague,
}) => {
  const base = addBase(member, [{ name: "Geheimgerät", place: "Halle" }]);
  await colleague.signIn();
  await page.goto(base.address(0));
  await expect(
    page.getByRole("heading", { name: "Nicht gefunden" }),
  ).toBeVisible();
  const content = await page.content();
  for (const text of ["Geheimgerät", "Halle", "Geräte", "Lager"]) {
    expect(content).not.toContain(text);
  }
});

test("fills a phone, and the form for a comment stays in sight", async ({
  page,
  member,
}) => {
  const base = addBase(member, [
    { name: "Bohrer", place: "Halle" },
    { name: "Säge", place: "Halle" },
  ]);
  const size = { width: 375, height: 760 };
  await page.setViewportSize(size);
  await member.signIn();
  await page.goto(base.path);
  const line = button(page.getByRole("rowheader"), /^Bohrer/);
  await hydrated(line);
  await line.click();
  const entry = entryOf(page, "Bohrer");
  await expect(entry.getByText("Noch keine Kommentare.")).toBeAttached();
  expect(await entry.boundingBox()).toEqual({ x: 0, y: 0, ...size });
  await expect(await editorOf(entry, "Neuer Kommentar")).toBeInViewport();
  const step = button(entry, "Nächster Eintrag");
  const before = await step.boundingBox();
  await step.click();
  const next = entryOf(page, "Säge");
  await expect(next.getByText("Noch keine Kommentare.")).toBeAttached();
  // Under the finger there is still the same button.
  expect(await button(next, "Nächster Eintrag").boundingBox()).toEqual(before);
  await expect(await editorOf(next, "Neuer Kommentar")).toBeInViewport();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await button(next, "Schließen").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(line).toBeVisible();
});
