import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import {
  addPage,
  choosePlace,
  expect,
  goTo,
  hydrated,
  newPageButton,
  openBeside,
  sql,
  test,
  type Member,
} from "./fixtures";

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
const undo = (page: Page) =>
  page.getByRole("button", { name: "Rückgängig" }).first();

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

/** Adds a section to the project and returns what of the list a task is dropped on. */
function addSection(
  page: Page,
  { project, workspace }: Member,
  name: string,
  position: number,
) {
  const id = randomUUID();
  sql(
    `INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES ('${id}', '${workspace.id}', '${project.id}', '${name}', ${position});`,
  );
  return page.locator(`[data-drag-list="${id}"]`);
}

/** Adds a page to the project in a window of its own. */
async function addBeside(
  page: Page,
  project: { id: string; path: string },
  title: string,
) {
  const other = await openBeside(page, `${project.path}/dokumentation`);
  const add = newPageButton(other, project.id);
  await hydrated(add);
  await addPage(other, () => add.click(), title);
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
    await dragOver(page, first, rowOf(page, goal), false);
    await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
    await page.mouse.up();
    await expect(first).toHaveCount(0);

    await page
      .getByRole("button", { name: `Aktionen für Zweite ${run}` })
      .click();
    await page
      .getByRole("menuitem", { name: "In ein anderes Projekt verschieben" })
      .click();
    const sheet = page.getByRole("dialog", {
      name: `„Zweite ${run}“ verschieben`,
    });
    await choosePlace(sheet, "Neues Projekt", goal);
    await sheet.getByRole("button", { name: "Verschieben" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(task(page, `Zweite ${run}`)).toHaveCount(0);
    await undo(page).click();
    await expect(task(page, `Zweite ${run}`)).toBeVisible();
  });
}

test("moves a task to a section by its title and by the free end of its row", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const title = `Zeile ${run}`;
  const address = member.addTask(title);
  const first = addSection(page, member, "Einkauf", 1);
  const second = addSection(page, member, "Versand", 2);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);

  await dragOver(page, link.getByText(title), first, false);
  await page.mouse.up();
  await expect(first.getByRole("link", { name: title })).toBeVisible();
  await expect(page).toHaveURL(`${baseUrl}${member.project.path}`);

  const row = (await page
    .locator("[data-task-row]")
    .filter({ has: page.getByRole("link", { name: title }) })
    .boundingBox())!;
  const to = await middleOf(second);
  // Left of the button of its menu.
  await page.mouse.move(row.x + row.width - 80, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 4, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 2 });
  await page.mouse.up();
  await expect(second.getByRole("link", { name: title })).toBeVisible();

  await page.getByRole("button", { name: /^Nummer .* kopieren$/ }).click();
  await page.getByRole("button", { name: `Aktionen für ${title}` }).click();
  await expect(
    page.getByRole("menu", { name: `Aktionen für ${title}` }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(`${baseUrl}${member.project.path}`);

  await link.click();
  await expect(page).toHaveURL(`${baseUrl}${address}`);

  await goTo(page, member.project.path);
  const check = page.getByRole("checkbox", { name: `Erledigt: ${title}` });
  await hydrated(check);
  await check.click();
  await expect
    .poll(() =>
      psql(
        "postgres",
        `SELECT s.category FROM app.task t JOIN app.task_status s ON s.id = t.status_id WHERE t.workspace_id = '${member.workspace.id}'`,
      ),
    )
    .toBe("done");
});

test("leaves a task where it is for somebody who only reads", async ({
  page,
  member,
}) => {
  const title = `Zeile ${member.workspace.name}`;
  member.addTask(title);
  addSection(page, member, "Einkauf", 1);
  member.mayEdit(false);
  await member.signIn();
  await page.goto(member.project.path);
  const link = task(page, title);
  await hydrated(link);
  const from = await middleOf(link.getByText(title));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 60, { steps: 8 });
  await expect(page.locator("[data-drag-line]")).toHaveCount(0);
  await page.mouse.up();
  await expect(link).toBeVisible();
  expect(
    psql(
      "postgres",
      `SELECT count(*) FROM app.task_project WHERE project_id = '${member.project.id}' AND section_id IS NULL`,
    ),
  ).toBe("1");
});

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
  await choosePlace(sheet, "Welches Projekt", `Zweites ${run}`);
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
  await addBeside(page, member.project, title);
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
      await addBeside(page, member.project, title);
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
