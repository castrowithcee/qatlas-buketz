import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, hydrated, openBeside, test } from "./fixtures";

const sidebarOf = (page: Page) =>
  page.getByRole("group", { name: "Seitenleiste" });
/** The row of a project in the sidebar. */
const rowOf = (page: Page, name: string) =>
  sidebarOf(page).getByRole("link", { name, exact: true });
const task = (page: Page, title: string) =>
  page.getByRole("main").getByRole("link", { name: title });
/** The innermost entry around a link. A tree has entries in entries. */
const entryAround = (link: Locator) =>
  link.locator("xpath=ancestor::*[@data-drag-item][1]");
const label = (page: Page) => page.locator("[data-drag-label]");
const undo = (page: Page) => page.getByRole("button", { name: "Rückgängig" });

async function middleOf(element: Locator) {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Takes the entry around `content`, by its handle or by that, and holds it over the target. */
async function dragOver(
  page: Page,
  content: Locator,
  target: Locator,
  byHandle = true,
) {
  await content.hover();
  const handle = entryAround(content).locator("[data-drag-handle]").first();
  const from = await middleOf(byHandle ? handle : content);
  const to = await middleOf(target);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 4, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 2 });
}

/** Adds a page through the form, as in the page for a new one. */
async function addPage(page: Page, path: string, title: string) {
  const other = await openBeside(page, `${path}/dokumentation/neu`);
  const field = other.getByLabel("Titel", { exact: true });
  await hydrated(field);
  await field.fill(title);
  await other.getByRole("button", { name: "Seite anlegen" }).click();
  await expect(
    other.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await other.close();
}

test("moves a task from the list to a project of the sidebar and back", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const title = `Aufgabe ${run}`;
  const goal = `Ziel ${run}`;
  const { path } = member.addProject(goal);
  member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);

  // Its own project is no target, and Escape leaves everything as it is.
  await dragOver(page, link, rowOf(page, member.project.name));
  await expect(page.locator("[data-drag-line]")).toHaveCount(0);
  const to = await middleOf(rowOf(page, goal));
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
  await page.keyboard.press("Escape");
  await expect(label(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(link).toBeVisible();
  await expect(undo(page)).toHaveCount(0);

  await dragOver(page, link, rowOf(page, goal));
  await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
  await page.mouse.up();
  await expect(
    page.getByText(`„${title}“ liegt jetzt in „${goal}“`),
  ).toBeVisible();
  await expect(link).toHaveCount(0);

  await undo(page).click();
  await expect(
    page.getByText(`„${title}“ liegt wieder in „${member.project.name}“.`),
  ).toBeVisible();
  await expect(link).toBeVisible();
  const other = await openBeside(page, path);
  await expect(other.getByRole("heading", { name: goal })).toBeVisible();
  await expect(task(other, title)).toHaveCount(0);
});

for (const [name, query] of [
  ["Kanban", "?darstellung=kanban"],
  ["Tabelle", "?darstellung=tabelle"],
] as const) {
  test(`moves a task from ${name} by dragging and through its menu`, async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const goal = `Ziel ${run}`;
    member.addProject(goal);
    member.addTask(`Erste ${run}`);
    member.addTask(`Zweite ${run}`);
    await member.signIn();
    await page.goto(member.project.path + query);
    const first = task(page, `Erste ${run}`);
    await hydrated(first);
    // A card of the board is taken anywhere, a row of the table at its handle.
    await dragOver(page, first, rowOf(page, goal), name === "Tabelle");
    await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
    await page.mouse.up();
    await expect(first).toHaveCount(0);

    await page
      .getByRole("button", {
        name: `${name === "Kanban" ? "Aktionen für" : "Verschieben:"} Zweite ${run}`,
      })
      .click();
    await page
      .getByRole("menuitem", { name: "In ein anderes Projekt verschieben" })
      .click();
    const sheet = page.getByRole("dialog", {
      name: `„Zweite ${run}“ verschieben`,
    });
    await sheet.getByLabel("Neues Projekt").selectOption(goal);
    await sheet.getByRole("button", { name: "Verschieben" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(task(page, `Zweite ${run}`)).toHaveCount(0);
    await undo(page).click();
    await expect(task(page, `Zweite ${run}`)).toBeVisible();
  });
}

test("asks which of its projects a task from Meine Aufgaben leaves", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const title = `Beide ${run}`;
  const second = member.addProject(`Zweites ${run}`);
  const goal = `Ziel ${run}`;
  const { path } = member.addProject(goal);
  member.addTask(title, { own: true, to: [member.project.id, second.id] });
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/aufgaben`);
  const link = task(page, title);
  await hydrated(link);
  await dragOver(page, link, rowOf(page, goal));
  await page.mouse.up();
  const sheet = page.getByRole("dialog", { name: `„${title}“ verschieben` });
  await sheet.getByLabel(/^Welches Projekt/).selectOption(`Zweites ${run}`);
  await sheet.getByRole("button", { name: "Verschieben" }).click();
  await expect(
    page.getByText(`liegt jetzt in „${goal}“ statt in „Zweites ${run}“.`),
  ).toBeVisible();
  for (const [address, count] of [
    [member.project.path, 1],
    [path, 1],
    [second.path, 0],
  ] as const) {
    const other = await openBeside(page, address);
    await expect(
      other.getByRole("heading", { name: "Aufgaben", exact: true }),
    ).toBeAttached();
    await expect(task(other, title)).toHaveCount(count);
  }
});

test("moves a page to a project of the sidebar and back", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const title = `Seite ${run}`;
  const goal = `Ziel ${run}`;
  member.addProject(goal);
  await member.signIn();
  await addPage(page, member.project.path, title);
  await page.goto(`${member.project.path}/dokumentation`);
  const link = page
    .getByRole("main")
    .getByRole("link", { name: title, exact: true });
  await hydrated(link);

  await dragOver(page, link, rowOf(page, goal));
  await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(link).toBeVisible();

  await dragOver(page, link, rowOf(page, goal));
  await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
  await page.mouse.up();
  await expect(
    page.getByText(`„${title}“ liegt jetzt in „${goal}“.`),
  ).toBeVisible();
  await expect(link).toHaveCount(0);
  await undo(page).click();
  await expect(link).toBeVisible();
});

test.describe("with a finger", () => {
  test.use({
    viewport: { width: 1024, height: 768 },
    isMobile: true,
    hasTouch: true,
  });
  // Playwright itself only taps.
  test.skip(({ browserName }) => browserName !== "chromium", "needs CDP");

  /** Presses the element until it is picked up. */
  async function hold(page: Page, element: Locator) {
    await element.scrollIntoViewIfNeeded();
    const session = await page.context().newCDPSession(page);
    const send = (type: string, ...touchPoints: { x: number; y: number }[]) =>
      session.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints,
      });
    const from = await middleOf(element);
    await send("touchStart", from);
    await expect(entryAround(element)).toHaveCSS("opacity", "0.5");
    return {
      async moveTo({ x, y }: { x: number; y: number }) {
        for (const part of [0.25, 0.5, 0.75, 1]) {
          await send("touchMove", {
            x: from.x + (x - from.x) * part,
            y: from.y + (y - from.y) * part,
          });
        }
      },
      lift: () => send("touchEnd"),
    };
  }

  test("opens the menu of a task, and stays on the page", async ({
    page,
    member,
  }) => {
    const title = `Aufgabe ${member.workspace.name}`;
    member.addTask(title);
    await member.signIn();
    await page.goto(member.project.path);
    const link = task(page, title);
    await hydrated(link);
    const finger = await hold(page, link);
    await finger.lift();
    await expect(
      page.getByRole("menu", { name: `Aktionen für ${title}` }),
    ).toBeVisible();
    await expect(page).toHaveURL(`${baseUrl}${member.project.path}`);
  });

  test("drags a page below another one", async ({ page, member }) => {
    const run = member.workspace.name;
    await member.signIn();
    for (const title of [`Oben ${run}`, `Unten ${run}`]) {
      await addPage(page, member.project.path, title);
    }
    await page.goto(`${member.project.path}/dokumentation`);
    const pages = page.getByRole("main");
    const row = (name: string) =>
      pages.getByRole("link", { name: `${name} ${run}`, exact: true });
    const upper = row("Oben");
    const lower = row("Unten");
    await hydrated(lower);
    const finger = await hold(page, lower);
    await finger.moveTo(await middleOf(upper));
    await expect(label(page)).toHaveText(`Unter „Oben ${run}“ verschieben`);
    await finger.lift();
    await expect(
      pages.getByRole("button", { name: `Unterseiten von Oben ${run}` }),
    ).toBeVisible();
    await expect(undo(page)).toBeVisible();
  });
});
