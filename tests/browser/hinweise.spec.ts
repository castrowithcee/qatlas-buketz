import type { Page } from "@playwright/test";
import { expect, hydrated, openBeside, sql, test } from "./fixtures";
import { layer, lift, pull, uncover } from "./touch";

test.use({
  viewport: { width: 375, height: 812 },
  isMobile: true,
  hasTouch: true,
});

/** As the worker writes it when the status of the task changed. */
const tell = (userId: string, title: string) =>
  sql(`INSERT INTO app.notification (account_id, event, events, task_id)
SELECT '${userId}', 'status', '{status}', id FROM app.task WHERE title = '${title}';`);

const rows = (page: Page, title: string) =>
  page
    .getByRole("list", { name: "Hinweise" })
    .getByRole("listitem")
    .filter({ has: page.locator("[data-note-link]", { hasText: title }) })
    // Not the day around it.
    .last();
const link = (page: Page, title: string) =>
  page.getByRole("main").getByRole("link", { name: new RegExp(title) });
const filter = (page: Page, name: RegExp) =>
  page.getByRole("navigation", { name: "Auswahl" }).getByRole("link", { name });
const undo = (page: Page) =>
  page.getByRole("button", { name: "Rückgängig" }).first();

test("reads, filters and marks all as read", async ({ page, member }) => {
  const [first, second] = [1, 2].map(
    (n) => `Lesen ${n} ${member.workspace.name}`,
  );
  for (const title of [first!, second!]) {
    member.addTask(title);
    tell(member.userId, title);
  }
  await member.signIn();
  await page.goto("/hinweise");
  await hydrated(link(page, first!));
  await expect(page.getByRole("heading", { name: "Heute" })).toBeVisible();
  await expect(filter(page, /^Ungelesen 2$/)).toBeVisible();

  await rows(page, first!)
    .getByRole("button", { name: "Als gelesen markieren" })
    .tap();
  await expect(page.getByText("Als gelesen markiert")).toBeVisible();
  await expect(filter(page, /^Ungelesen 1$/)).toBeVisible();
  await filter(page, /^Ungelesen/).tap();
  await expect(page).toHaveURL(/filter=ungelesen/);
  await expect(link(page, second!)).toBeVisible();
  await expect(link(page, first!)).toHaveCount(0);

  const all = page.getByRole("button", { name: "Alle gelesen" });
  await hydrated(all);
  await all.tap();
  await expect(page.getByText(/^Alles gelesen\./)).toBeVisible();
  await expect(all).toBeDisabled();
});

test("swipes to read and to remove, and takes both back", async ({
  page,
  member,
}) => {
  const title = `Wischen ${member.workspace.name}`;
  member.addTask(title);
  tell(member.userId, title);
  await member.signIn();
  await page.goto("/hinweise");
  const entry = link(page, title);
  await hydrated(entry);

  await uncover(page, entry, 120);
  await expect(layer(page)).toHaveText("Gelesen");
  await lift(entry);
  await expect(page.getByText("Als gelesen markiert")).toBeVisible();
  await expect(filter(page, /^Ungelesen$/)).toBeVisible();
  await undo(page).tap();
  await expect(filter(page, /^Ungelesen 1$/)).toBeVisible();

  await expect(layer(page)).toHaveCount(0);
  await pull(entry, { x: -152 });
  await lift(entry);
  await expect(layer(page).locator("button")).toHaveText(["Mehr", "Entfernen"]);
  await layer(page).locator("button", { hasText: "Entfernen" }).tap();
  await expect(entry).toHaveCount(0);
  await expect(page.getByText("Hinweis entfernt")).toBeVisible();
  const other = await openBeside(page, "/hinweise");
  await expect(other.getByText(/Noch keine Hinweise/)).toBeVisible();
  await other.close();
  await undo(page).tap();
  await expect(entry).toBeVisible();
  await expect(filter(page, /^Ungelesen 1$/)).toBeVisible();
});

test("mutes from a notification", async ({ page, member }) => {
  const title = `Stumm ${member.workspace.name}`;
  member.addTask(title);
  tell(member.userId, title);
  await member.signIn();
  await page.goto("/hinweise");
  await hydrated(link(page, title));
  const opener = page.getByRole("button", {
    name: new RegExp(`Aktionen für .*${title}`),
  });
  await opener.tap();
  await page.getByRole("menuitem", { name: "Stummschalten" }).tap();
  await expect(
    page.getByText("Nur noch Erwähnungen und Zuweisungen melden sich"),
  ).toBeVisible();
  await opener.tap();
  await expect(
    page.getByRole("menuitem", { name: "Stummschaltung aufheben" }),
  ).toBeVisible();
});

test("watches a task from its menu, also as a reader", async ({
  page,
  member,
}) => {
  const title = `Beobachten ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const opener = page.getByRole("button", { name: `Aktionen für ${title}` });
  await hydrated(opener);
  await opener.tap();
  await page.getByRole("menuitem", { name: "Beobachten", exact: true }).tap();
  await expect(
    page.getByText("Du bekommst Hinweise zu Änderungen"),
  ).toBeVisible();
  await opener.tap();
  await expect(
    page.getByRole("menuitem", { name: "Nicht mehr beobachten" }),
  ).toBeVisible();

  member.mayEdit(false);
  const reader = await openBeside(page, member.project.path);
  const task = reader.getByRole("main").getByRole("link", { name: title });
  await hydrated(task);
  await task.tap();
  const sheet = reader.getByRole("dialog", { name: "Aufgabe", exact: true });
  const actions = sheet.getByRole("button", { name: "Aktionen", exact: true });
  await hydrated(actions);
  await actions.tap();
  await reader.getByRole("menuitem", { name: "Nicht mehr beobachten" }).tap();
  await expect(sheet.getByText("Du beobachtest das nicht mehr")).toBeVisible();
});
