import { setTimeout } from "node:timers/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, hydrated, reload, test } from "./fixtures";

const DRAFT = "Halb fertig";

/** Opens a task of the list as a sheet, which on a wide screen lies beside it. */
async function openSheet(page: Page, projectPath: string, title: string) {
  await page.goto(projectPath);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  return page.getByRole("dialog", { name: "Aufgabe", exact: true });
}

const commentField = (task: Locator) =>
  task.getByRole("textbox", { name: "Neuer Kommentar" });
const keptText = (task: Locator, name: string) =>
  task.getByRole("textbox", { name, exact: true });

/** The editor has taken the place of the text field, and takes input. */
const isWritable = (field: Locator) =>
  expect(field).toHaveAttribute("contenteditable", "true");

async function draftComment(task: Locator) {
  await isWritable(commentField(task));
  await commentField(task).fill(DRAFT);
}

for (const { as, width } of [
  { as: "sheet", width: 375 },
  { as: "sheet", width: 1280 },
  { as: "whole page", width: 375 },
  { as: "whole page", width: 1280 },
]) {
  test(`keeps a task that somebody deletes, and what is written in it, as a ${as} at ${width} pixels`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const title = `Aufgabe ${member.workspace.name}`;
    const address = member.addTask(title);
    await member.signIn();
    let task: Locator;
    if (as === "sheet") {
      task = await openSheet(page, member.project.path, title);
    } else {
      await page.goto(address);
      task = page.getByRole("main");
    }
    await draftComment(task);

    member.deleteTask(title);
    await expect(task.getByText("Diese Aufgabe wurde gelöscht.")).toBeVisible();
    await expect(
      task.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(commentField(task)).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await expect(keptText(task, "Kommentar")).toHaveValue(DRAFT);
    await expect(keptText(task, "Kommentar")).not.toBeEditable();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

    await task.getByRole("button", { name: "Wiederherstellen" }).press("Enter");
    await isWritable(commentField(task));
    await expect(task.getByText("Diese Aufgabe wurde gelöscht.")).toHaveCount(
      0,
    );
    await expect(commentField(task)).toHaveText(DRAFT);
    const comment = task.getByRole("listitem").filter({ hasText: DRAFT });
    await expect(comment).toHaveCount(0);
    await task.getByRole("button", { name: "Senden", exact: true }).click();
    await expect(comment).toBeVisible();
    await expect(commentField(task)).toHaveText("");
  });
}

/** Picks an empty own field of the task below "Feld". */
async function addOwnField(sheet: Locator, name: string) {
  const add = sheet.getByRole("button", { name: "Feld", exact: true });
  await hydrated(add);
  await add.click();
  await sheet.getByRole("option", { name, exact: true }).click();
}

test("keeps what is written in a field that somebody archives", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  member.addField("Notiz");
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  await addOwnField(sheet, "Notiz");
  await keptText(sheet, "Notiz").fill(DRAFT);

  member.archiveField("Notiz");
  const notice = sheet.getByText(/^Dieses Feld wurde archiviert/);
  await expect(notice).toBeVisible();
  await expect(keptText(sheet, "Notiz")).toHaveValue(DRAFT);
  await expect(keptText(sheet, "Notiz")).not.toBeEditable();
  await isWritable(commentField(sheet));
  await sheet.getByRole("button", { name: "Eingabe verwerfen" }).click();
  await expect(notice).toHaveCount(0);
});

for (const width of [375, 1280]) {
  test(`keeps what is written while the right to edit is gone at ${width} pixels`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const title = `Aufgabe ${member.workspace.name}`;
    member.addTask(title);
    member.addField("Notiz");
    await member.signIn();
    const sheet = await openSheet(page, member.project.path, title);
    await draftComment(sheet);
    await addOwnField(sheet, "Notiz");
    await keptText(sheet, "Notiz").fill(DRAFT);

    member.mayEdit(false);
    await expect(sheet.getByText(/nicht mehr bearbeiten/)).toBeVisible();
    await expect(sheet.getByText(/nicht mehr kommentieren/)).toBeVisible();
    await expect(sheet.getByRole("heading", { name: title })).toBeVisible();
    for (const name of ["Notiz", "Kommentar"]) {
      await expect(keptText(sheet, name)).toHaveValue(DRAFT);
      await expect(keptText(sheet, name)).not.toBeEditable();
    }

    member.mayEdit(true);
    await expect(commentField(sheet)).toHaveText(DRAFT);
    await isWritable(commentField(sheet));
    const note = sheet.locator('[data-tip="Notiz ändern"]');
    await expect(note).toContainText(DRAFT);
    await expect(
      sheet.getByText("Deine Eingabe ist noch nicht gespeichert."),
    ).toBeVisible();
    await note.click();
    await expect(keptText(sheet, "Notiz")).toHaveValue(DRAFT);
    await expect(keptText(sheet, "Notiz")).toBeEditable();
    await expect(sheet.getByText(/nicht mehr (bearbeiten|komm)/)).toHaveCount(
      0,
    );
    await expect(
      sheet.getByRole("listitem").filter({ hasText: DRAFT }),
    ).toHaveCount(0);
  });
}

/** What this tab keeps of inputs. */
const keptInputs = (page: Page) =>
  page.evaluate(() =>
    Object.entries(sessionStorage).filter(([key]) =>
      key.startsWith("buketz.unsent"),
    ),
  );

for (const width of [375, 1280]) {
  test(`leaves nothing but the own text after losing the project at ${width} pixels`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const title = `Geheim ${member.workspace.name}`;
    member.addTask(title);
    colleague.addComments(title, 1);
    await member.signIn();
    const sheet = await openSheet(page, member.project.path, title);
    await expect(
      sheet.getByRole("listitem").filter({ hasText: "Später 1" }),
    ).toBeVisible();
    await draftComment(sheet);
    await sheet.locator('[data-tip="Titel ändern"]').click();
    await keptText(sheet, "Titel").fill(`${title} ergänzt`);

    member.loseProject();
    // The page behind the address, after everything was loaded anew.
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: "Nicht mehr verfügbar" }),
    ).toBeVisible();
    await expect(keptText(main, "Kommentar")).toHaveValue(DRAFT);
    await expect(keptText(main, "Titel")).toHaveValue("ergänzt");
    const content = await page.content();
    for (const text of [title, member.project.name, "Später 1"]) {
      expect(content).not.toContain(text);
    }
    expect(await keptInputs(page)).toEqual([]);

    await reload(page);
    await expect(
      main.getByRole("heading", { name: "Nicht gefunden" }),
    ).toBeVisible();
    await expect(main.getByRole("textbox")).toHaveCount(0);
  });
}

test("offers the own text also when a refresh ends before the page is loaded anew", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const title = `Geheim ${member.workspace.name}`;
  member.addTask(title);
  member.addField("Notiz");
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  await draftComment(sheet);

  let load = () => {};
  const loading = new Promise<void>((resolve) => (load = resolve));
  let refreshing = false;
  await page.route(
    ({ pathname }) => pathname.startsWith(member.project.path),
    async (route) => {
      const request = route.request();
      const headers = request.headers();
      if (request.resourceType() === "document") {
        load();
        // Time to end the refresh and to show its answer.
        await setTimeout(1000);
      } else if (headers["rsc"] && !headers["next-router-prefetch"]) {
        refreshing = true;
        await loading;
      }
      // WebKit cancels the refresh once the load begins.
      await route.continue().catch(() => {});
    },
  );
  member.archiveField("Notiz");
  await expect.poll(() => refreshing).toBe(true);
  const loaded = page.waitForEvent("domcontentloaded");
  member.loseProject();
  await loaded;
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "Nicht mehr verfügbar" }),
  ).toBeVisible();
  await expect(keptText(main, "Kommentar")).toHaveValue(DRAFT);
  expect(await keptInputs(page)).toEqual([]);
});

test("leaves nothing but the own text of a task that nobody can restore", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const title = `Geheim ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  await draftComment(sheet);

  member.deleteTask(title, true);
  await expect(
    sheet.getByRole("heading", { name: "Nicht mehr verfügbar" }),
  ).toBeVisible();
  await expect(sheet.getByRole("textbox")).toHaveCount(1);
  await expect(keptText(sheet, "Kommentar")).toHaveValue(DRAFT);
  await expect(sheet.getByText("gelöscht")).toHaveCount(0);
  expect(await page.content()).not.toContain(title);
  expect(await keptInputs(page)).toEqual([]);
  await sheet.getByRole("button", { name: "Schließen" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
});

test("closes the sheet of a task that one deletes oneself", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const actions = sheet.getByRole("button", { name: "Aktionen", exact: true });
  await hydrated(actions);
  await actions.click();
  await sheet.getByRole("menuitem", { name: "Löschen" }).click();
  await page
    .getByRole("dialog", { name: "Aufgabe löschen" })
    .getByRole("button", { name: "Löschen", exact: true })
    .click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  await expect(page.getByText(`„${title}“ gelöscht.`)).toBeVisible();
  await page.keyboard.press("F8");
  await expect(page.getByRole("button", { name: "Rückgängig" })).toBeFocused();
});
