import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { send } from "./apps";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";
import { ownList, type Made, type Place } from "./own-status-list";

const pathOf = (workspace: { id: string }) =>
  `/workspaces/${workspace.id}/aufgaben`;
const task = (page: Page, title: string) =>
  page.getByRole("main").getByRole("link", { name: title });
const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Aufgabe", exact: true });

/** The entry of the sidebar with its number; none for zero. */
const expectOpen = (page: Page, count: number) =>
  expect(
    page
      .getByRole("group", { name: "Seitenleiste" })
      .getByRole("link", { name: /^Meine Aufgaben/ }),
  ).toHaveAccessibleName(
    count > 0
      ? new RegExp(`^Meine Aufgaben ?, ${count} offen$`)
      : "Meine Aufgaben",
  );

/** Finishes a new task through the API, as an agent would. */
async function finish(page: Page, workspaceId: string, address: string) {
  const status = psql(
    "postgres",
    `SELECT id FROM app.task_status WHERE workspace_id = '${workspaceId}' AND is_default_done`,
  );
  const response = await page.request.patch(
    `/api/v1/tasks/${address.split("/").at(-1)}`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { version: 1, status },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
}

test("shows the own tasks of two projects and follows a change through the API", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const second = member.addProject(`Zweites ${run}`);
  const first = member.addTask(`Erste ${run}`, { own: true });
  member.addTask(`Beide ${run}`, {
    own: true,
    to: [member.project.id, second.id],
  });
  member.addTask(`Zweite ${run}`, { own: true, to: [second.id] });
  member.addTask(`Fremde ${run}`);
  await member.signIn();
  await page.goto(pathOf(member.workspace));

  for (const title of ["Erste", "Beide", "Zweite"]) {
    await expect(task(page, `${title} ${run}`)).toHaveCount(1);
  }
  await expect(task(page, `Fremde ${run}`)).toHaveCount(0);
  await expectOpen(page, 3);

  await finish(page, member.workspace.id, first);
  await expect(task(page, `Erste ${run}`)).toHaveCount(0);
  await expectOpen(page, 2);

  await page
    .getByRole("navigation", { name: "Ansichten" })
    .getByRole("link", { name: /^Abgeschlossen/ })
    .click();
  await expect(task(page, `Erste ${run}`)).toBeVisible();
  await expect(task(page, `Beide ${run}`)).toHaveCount(0);
});

test("opens a task over the display and returns to it", async ({
  page,
  member,
}) => {
  const title = `Aufgabe ${member.workspace.name}`;
  const address = member.addTask(title, { own: true });
  await member.signIn();
  await page.goto(`${pathOf(member.workspace)}?gruppe=status`);
  const link = task(page, title);
  await hydrated(link);
  await link.click();
  await expect(
    sheetOf(page).getByRole("heading", { name: title }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(
    page.getByRole("heading", { level: 1, name: "Meine Aufgaben" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheetOf(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/aufgaben\?gruppe=status$/);
  await expect(link).toBeVisible();

  await link.click();
  await expect(sheetOf(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await reload(page);
  await expect(
    page.getByRole("heading", { level: 1, name: member.project.name }),
  ).toBeVisible();
  await expect(sheetOf(page)).toHaveCount(0);
});

test("adds a task for the account in the project it chooses", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const second = member.addProject(`Zweites ${run}`);
  await member.signIn();
  await page.goto(pathOf(member.workspace));
  const add = page.getByRole("button", { name: "Aufgabe", exact: true });
  await hydrated(add);
  await add.click();
  const sheet = page.getByRole("dialog", { name: "Neue Aufgabe" });
  await sheet.getByRole("button", { name: "Projekt wählen" }).click();
  await page.getByRole("menuitemradio", { name: `Zweites ${run}` }).click();
  const title = sheet.getByRole("textbox", { name: "Titel" });
  await expect(title).toBeFocused();
  await title.fill(`Neu ${run}`);
  await title.press("Enter");
  await expect(sheet.getByText(`„Neu ${run}“ angelegt.`)).toBeVisible();
  await expectOpen(page, 1);

  await sheet.getByRole("link", { name: "Aufgabe öffnen" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(
    sheetOf(page).getByRole("heading", { name: `Neu ${run}` }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${second.path}/aufgaben/`));
  await page.keyboard.press("Escape");
  await expect(task(page, `Neu ${run}`)).toBeVisible();
});

test("returns to the display also when the load cancels a refresh of the lost task", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const second = member.addProject(`Zweites ${run}`);
  member.addTask(`Erste ${run}`, { own: true });
  member.addTask(`Zweite ${run}`, { own: true, to: [second.id] });
  member.addField("Notiz");
  await member.signIn();
  await page.goto(`${pathOf(member.workspace)}?gruppe=status`);
  const link = task(page, `Zweite ${run}`);
  await hydrated(link);
  await link.click();
  const draft = sheetOf(page).getByRole("textbox", { name: /Neuer Kommentar/ });
  await expect(draft).toHaveAttribute("contenteditable", "true");
  await draft.fill("Halb fertig");

  let load = () => {};
  const loading = new Promise<void>((resolve) => (load = resolve));
  let refreshing = false;
  await page.route(
    ({ pathname }) => pathname.startsWith(`/workspaces/${member.workspace.id}`),
    async (route) => {
      const request = route.request();
      const headers = request.headers();
      if (request.resourceType() === "document") {
        load();
        // Time for Next.js to answer the canceled refresh with a load of its own.
        await setTimeout(1000);
      } else if (headers["rsc"] && !headers["next-router-prefetch"]) {
        refreshing = true;
        await loading;
        await setTimeout(1000);
      }
      await route.continue().catch(() => {});
    },
  );
  member.archiveField("Notiz");
  await expect.poll(() => refreshing).toBe(true);
  member.loseProject(second.id);
  await expect(
    page.getByRole("textbox", { name: "Kommentar", exact: true }),
  ).toHaveValue("Halb fertig");
  await expect(page).toHaveURL(/\/aufgaben\?gruppe=status$/);
  await expect(task(page, `Erste ${run}`)).toBeVisible();
  await expect(page.getByText(`Zweite ${run}`)).toHaveCount(0);
});

test("lets go of a lost project alone and offers what was written in it", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  const second = member.addProject(`Zweites ${run}`);
  const third = member.addProject(`Drittes ${run}`);
  member.addTask(`Erste ${run}`, { own: true });
  member.addTask(`Zweite ${run}`, { own: true, to: [second.id] });
  member.addTask(`Dritte ${run}`, { own: true, to: [third.id] });
  await member.signIn();
  await page.goto(`${pathOf(member.workspace)}?gruppe=status`);
  await expectOpen(page, 3);

  const link = task(page, `Zweite ${run}`);
  await hydrated(link);
  await link.click();
  const draft = sheetOf(page).getByRole("textbox", { name: /Neuer Kommentar/ });
  // The editor has taken the place of the text field.
  await expect(draft).toHaveAttribute("contenteditable", "true");
  await draft.fill("Halb fertig");

  member.loseProject(third.id);
  await expect(page.getByText(`Dritte ${run}`)).toHaveCount(0);
  await expectOpen(page, 2);
  await expect(draft).toHaveText("Halb fertig");

  member.loseProject(second.id);
  await expect(page).toHaveURL(/\/aufgaben\?gruppe=status$/);
  await expect(
    page.getByRole("textbox", { name: "Kommentar", exact: true }),
  ).toHaveValue("Halb fertig");
  await expect(sheetOf(page)).toHaveCount(0);
  await expect(page.getByText(`Zweite ${run}`)).toHaveCount(0);
  await expect(task(page, `Erste ${run}`)).toBeVisible();
  await expectOpen(page, 1);
});

test("shows a view that an agent saved", async ({ page, member }) => {
  const title = `Aufgabe ${member.workspace.name}`;
  member.addTask(title, { own: true });
  await member.signIn();
  const saved = await page.request.post(
    `/api/v1/workspaces/${member.workspace.id}/my-task-views`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { name: "Vom Agenten", presentation: "table", options: {} },
    },
  );
  expect(saved.status(), await saved.text()).toBe(201);
  await page.goto(pathOf(member.workspace));
  const view = page
    .getByRole("navigation", { name: "Ansichten" })
    .getByRole("link", { name: /^Vom Agenten/ });
  await view.click();
  await expect(view).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main").getByRole("table")).toBeVisible();
  await expect(task(page, title)).toBeVisible();
});

const lane = (page: Page, name: string) =>
  page.getByRole("region", { name: new RegExp(`^${name}`) });

async function dropOn(page: Page, card: Locator, target: Locator) {
  const middleOf = async (element: Locator) => {
    const box = (await element.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await card.hover();
  const from = await middleOf(card);
  const to = await middleOf(target.getByRole("heading"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 4, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 2 });
  await page.mouse.up();
}

test("groups by category and finishes tasks of two status lists by dragging", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const run = member.workspace.name;
  const add = (name: string): Place => {
    const full = `${name} ${run}`;
    return { ...member.addProject(full), name: full };
  };
  const marketing = add("Marketing");
  const sales = add("Sales");
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager')
      WHERE user_id = '${member.userId}' AND project_id IN ('${marketing.id}', '${sales.id}');`,
  );
  await member.signIn();
  const ofMarketing = await ownList(page, member.workspace.id, marketing, {
    Offen: "Idee",
    Erledigt: "Live",
  });
  const ofSales = await ownList(page, member.workspace.id, sales, {
    Offen: "Lead",
    Erledigt: "Gewonnen",
  });
  const addTask = (project: Place, title: string, status: string) =>
    send<Made>(page, "POST", `projects/${project.id}/tasks`, {
      title,
      status,
      assignee: member.userId,
    });
  await addTask(marketing, "Kampagne", ofMarketing.idOf("Idee"));
  await addTask(sales, "Kunde", ofSales.idOf("Lead"));
  await addTask(sales, "Altlast", ofSales.idOf("Verworfen"));
  const statusOf = (title: string) =>
    expect.poll(() =>
      psql(
        "postgres",
        `SELECT s.name FROM app.task t JOIN app.task_status s ON s.id = t.status_id
          WHERE t.workspace_id = '${member.workspace.id}' AND t.title = '${title}'`,
      ),
    );

  await goTo(page, `${pathOf(member.workspace)}?darstellung=kanban`);
  await expect(lane(page, "Offen")).toContainText("Kampagne");
  await expect(lane(page, "Offen")).toContainText("Kunde");
  await expect(lane(page, "Erledigt")).toContainText("Erledigte ausgeblendet");
  await expect(lane(page, "Verworfen")).toContainText(
    "Verworfene ausgeblendet",
  );

  for (const [title, done] of [
    ["Kampagne", "Live"],
    ["Kunde", "Gewonnen"],
  ] as const) {
    await hydrated(task(page, title));
    await dropOn(page, task(page, title), lane(page, "Erledigt"));
    await statusOf(title).toBe(done);
    await expect(task(page, title)).toHaveCount(0);
  }

  await goTo(
    page,
    `${pathOf(member.workspace)}?gruppe=kategorie&zeige=erledigt&zeige=verworfen`,
  );
  const headings = page.getByRole("main").getByRole("heading", { level: 3 });
  await expect(headings).toContainText(["Erledigt", "Verworfen"]);
  await expect(headings).toHaveCount(2);

  await page.setViewportSize({ width: 375, height: 760 });
  await goTo(
    page,
    `${pathOf(member.workspace)}?darstellung=kanban&gruppe=keine&spalten=kategorie&zeige=erledigt`,
  );
  await expect(lane(page, "Erledigt")).toContainText("Kampagne");
  await expect(lane(page, "Erledigt")).toContainText("Kunde");
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});
