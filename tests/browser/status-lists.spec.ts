import type { Locator, Page } from "@playwright/test";
import { psql } from "../integration/stack";
import { send } from "./apps";
import { expect, goTo, hydrated, sql, test, type Member } from "./fixtures";

// A task that was created in "Marketing" and is in "Sales" as well. Each project has a list of statuses for itself.

const CAMPAIGN = "Kampagne";
const CUSTOMER = "Kunde";
const CALL = "Anruf";

type Entry = { id: string; name: string; listId: string; version: number };
type Made = { id: string; version: number };
type Place = { id: string; name: string; path: string };

/** Gives the project a list of its own, with these names in place of some of the template. */
async function ownList(
  page: Page,
  workspaceId: string,
  project: Place,
  names: Record<string, string>,
) {
  const catalog = `workspaces/${workspaceId}/catalogs/statuses`;
  const list = await send(page, "POST", `${catalog}/lists`, {
    name: project.name,
    projectId: project.id,
  });
  const { data } = await send<{ data: Entry[] }>(
    page,
    "GET",
    `${catalog}?limit=100&fields=id,name,listId,version`,
  );
  const entries = new Map<string, Entry>();
  for (const entry of data.filter(({ listId }) => listId === list.id)) {
    const name = names[entry.name];
    entries.set(
      name ?? entry.name,
      name
        ? await send<Entry>(page, "PATCH", `${catalog}/${entry.id}`, {
            version: entry.version,
            name,
          })
        : entry,
    );
  }
  return {
    idOf: (name: string) => entries.get(name)!.id,
    rename: (name: string, next: string) =>
      send(page, "PATCH", `${catalog}/${entries.get(name)!.id}`, {
        version: entries.get(name)!.version,
        name: next,
      }),
  };
}

async function setUp(page: Page, member: Member) {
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
    "In Prüfung": "Angebot",
    Erledigt: "Gewonnen",
  });
  const addTask = (project: Place, title: string, status: string) =>
    send<Made>(page, "POST", `projects/${project.id}/tasks`, {
      title,
      status,
      assignee: member.userId,
    });
  /** The task of both projects. */
  const addCampaign = async (status: string) => {
    const made = await addTask(marketing, CAMPAIGN, ofMarketing.idOf(status));
    await send(page, "PUT", `tasks/${made.id}/projects/${sales.id}`, {
      version: made.version,
    });
  };
  return {
    sales,
    ofMarketing,
    ofSales,
    addCampaign,
    addToSales: (title: string, status: string) =>
      addTask(sales, title, ofSales.idOf(status)),
    /** The name of the status and of the project whose list it is in. */
    expectStored: (title: string, status: string, project: string) =>
      expect
        .poll(() =>
          psql(
            "postgres",
            `SELECT s.name || ' / ' || p.name FROM app.task t
               JOIN app.task_status s ON s.id = t.status_id
               JOIN app.status_list l ON l.id = s.list_id
               JOIN app.project p ON p.id = l.project_id
              WHERE t.workspace_id = '${member.workspace.id}' AND t.title = '${title}'`,
          ),
        )
        .toBe(`${status} / ${project} ${run}`),
  };
}

const linkIn = (within: Page | Locator, title: string) =>
  within.getByRole("link", { name: title });
const task = (page: Page, title: string) =>
  linkIn(page.getByRole("main"), title);
const lane = (page: Page, name: string) =>
  page.getByRole("region", { name: new RegExp(`^${name}`) });
const views = (page: Page) =>
  page.getByRole("navigation", { name: "Ansichten" });
const ignored = (page: Page) => page.getByText(/^Beim Öffnen übergangen/);

async function middleOf(element: Locator) {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function dropOn(page: Page, card: Locator, target: Locator) {
  await card.hover();
  const from = await middleOf(card);
  const to = await middleOf(target.getByRole("heading"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 4, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 2 });
  await page.mouse.up();
}

test("keeps a task of two projects on the board and moves it within its own list", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const { sales, addCampaign, addToSales, expectStored } = await setUp(
    page,
    member,
  );
  await addCampaign("Idee");
  await addToSales(CUSTOMER, "Lead");
  await goTo(page, `${sales.path}?darstellung=kanban`);

  // Its own status is said where the column has another name.
  const first = lane(page, "Lead");
  await expect(linkIn(first, CAMPAIGN)).toContainText("Idee");
  await expect(linkIn(first, CUSTOMER)).toBeVisible();
  await expect(linkIn(first, CUSTOMER)).not.toContainText("Lead");
  await expect(lane(page, "Gewonnen")).toContainText("Erledigte ausgeblendet");
  await expect(lane(page, "Idee")).toHaveCount(0);

  await hydrated(task(page, CAMPAIGN));
  await dropOn(page, task(page, CAMPAIGN), lane(page, "In Arbeit"));
  const moved = linkIn(lane(page, "In Arbeit"), CAMPAIGN);
  await expect(moved).toBeVisible();
  await expect(moved).not.toContainText("In Arbeit");
  await expectStored(CAMPAIGN, "In Arbeit", "Marketing");

  await page.getByRole("button", { name: "Rückgängig" }).first().click();
  await expect(
    page.getByText(`„${CAMPAIGN}“ hat wieder den Status von vorher.`),
  ).toBeVisible();
  await expect(linkIn(first, CAMPAIGN)).toContainText("Idee");
  await expectStored(CAMPAIGN, "Idee", "Marketing");

  await hydrated(task(page, CUSTOMER));
  await dropOn(page, task(page, CUSTOMER), lane(page, "Angebot"));
  await expect(linkIn(lane(page, "Angebot"), CUSTOMER)).toBeVisible();
  await expectStored(CUSTOMER, "Angebot", "Sales");
});

test("shows and checks off every task with its own list in list, table and sheet", async ({
  page,
  member,
}) => {
  const { sales, addCampaign, addToSales, expectStored } = await setUp(
    page,
    member,
  );
  await addCampaign("Idee");
  await addToSales(CUSTOMER, "Lead");

  await goTo(page, `${sales.path}?zeige=erledigt`);
  for (const [title, done, open, project] of [
    [CAMPAIGN, "Live", "Idee", "Marketing"],
    [CUSTOMER, "Gewonnen", "Lead", "Sales"],
  ] as const) {
    const check = page.getByRole("checkbox", { name: `Erledigt: ${title}` });
    await hydrated(check);
    await check.click();
    await expect(check).toBeChecked();
    await expectStored(title, done, project);
    await expect(check).toBeEnabled();
    await check.click();
    await expect(check).not.toBeChecked();
    await expectStored(title, open, project);
  }

  await goTo(page, `${sales.path}?gruppe=status`);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 3 })).toContainText(["Lead"]);
  const row = (title: string) =>
    main.getByRole("listitem").filter({ has: linkIn(page, title) });
  await expect(row(CAMPAIGN)).toContainText("Status: Idee");
  await expect(row(CUSTOMER)).not.toContainText("Status: Lead");

  await goTo(page, `${sales.path}?darstellung=tabelle`);
  const line = (title: string) =>
    main.getByRole("row").filter({ has: linkIn(page, title) });
  await expect(line(CAMPAIGN)).toContainText("Idee");
  await expect(line(CUSTOMER)).toContainText("Lead");

  await hydrated(task(page, CAMPAIGN));
  await task(page, CAMPAIGN).click();
  const status = page
    .getByRole("dialog", { name: "Aufgabe", exact: true })
    .locator('[data-tip="Status ändern"]');
  await expect(status).toContainText("Idee");
  await hydrated(status);
  await status.click();
  await expect(
    page.getByRole("listbox", { name: "Status" }).getByRole("option"),
  ).toContainText(["Idee", "In Arbeit", "In Prüfung", "Live", "Verworfen"]);
});

test("keeps the tasks in sight when the list behind an open view is another one", async ({
  page,
  member,
}) => {
  const { sales, ofSales, addCampaign, addToSales } = await setUp(page, member);
  await addCampaign("Idee");
  await addToSales(CUSTOMER, "Angebot");
  await addToSales(CALL, "In Arbeit");
  for (const status of ["Angebot", "In Arbeit"]) {
    await send(page, "POST", `projects/${sales.id}/views`, {
      name: `Nur ${status}`,
      presentation: "list",
      options: { filters: { status: [ofSales.idOf(status)] } },
    });
  }
  await goTo(page, sales.path);
  const offers = views(page).getByRole("link", { name: /^Nur Angebot/ });
  await hydrated(offers);
  await offers.click();
  await expect(offers).toHaveAttribute("aria-current", "page");
  await expect(task(page, CUSTOMER)).toBeVisible();
  await expect(task(page, CAMPAIGN)).toHaveCount(0);

  // Back to the list of the workspace, which knows no "Angebot". The open page follows by itself.
  const { version } = await send<{ version: number }>(
    page,
    "GET",
    `projects/${sales.id}/catalogs`,
  );
  const shared = psql(
    "postgres",
    `SELECT app.first_status_list('${member.workspace.id}')`,
  );
  await send(page, "PATCH", `projects/${sales.id}/catalogs`, {
    version,
    statusListId: shared,
  });
  await expect(ignored(page)).toContainText("ein Wert im Filter „Status“");
  for (const title of [CUSTOMER, CALL, CAMPAIGN]) {
    await expect(task(page, title)).toBeVisible();
  }

  // A status of the same name goes on to mean the same.
  const working = views(page).getByRole("link", { name: /^Nur In Arbeit/ });
  await working.click();
  await expect(working).toHaveAttribute("aria-current", "page");
  await expect(task(page, CALL)).toBeVisible();
  await expect(task(page, CUSTOMER)).toHaveCount(0);
  await expect(ignored(page)).toHaveCount(0);
});

test("puts statuses of one name together in the own tasks", async ({
  page,
  member,
}) => {
  const { addCampaign, addToSales } = await setUp(page, member);
  await addCampaign("In Arbeit");
  await addToSales(CUSTOMER, "In Arbeit");
  await addToSales(CALL, "Lead");
  await goTo(page, `/workspaces/${member.workspace.id}/aufgaben?gruppe=status`);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 3 })).toContainText([
    "Lead",
    "In Arbeit",
  ]);
  for (const title of [CAMPAIGN, CUSTOMER, CALL]) {
    await expect(task(page, title)).toHaveCount(1);
  }

  await goTo(
    page,
    `/workspaces/${member.workspace.id}/aufgaben?darstellung=kanban`,
  );
  for (const title of [CAMPAIGN, CUSTOMER]) {
    await expect(linkIn(lane(page, "In Arbeit"), title)).toBeVisible();
  }
  // Only the first list of the workspace keeps its empty columns.
  await expect(lane(page, "Lead")).toHaveCount(1);
  await expect(lane(page, "Angebot")).toHaveCount(0);
});

test("follows a renamed status of another project on a phone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const { sales, ofMarketing, addCampaign, expectStored } = await setUp(
    page,
    member,
  );
  await addCampaign("Idee");
  await goTo(page, `${sales.path}?darstellung=kanban`);
  const card = linkIn(lane(page, "Lead"), CAMPAIGN);
  await expect(card).toContainText("Idee");
  await hydrated(card);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  await ofMarketing.rename("Idee", "Einfall");
  await expect(card).toContainText("Einfall");

  await page.getByRole("button", { name: `Aktionen für ${CAMPAIGN}` }).click();
  await page.getByRole("menuitem", { name: "Status", exact: true }).click();
  await expect(page.getByRole("menuitemradio")).toContainText([
    ...["Einfall", "In Arbeit", "In Prüfung", "Live", "Verworfen"],
  ]);
  await page.getByRole("menuitemradio", { name: "In Arbeit" }).click();
  await expectStored(CAMPAIGN, "In Arbeit", "Marketing");
  await expect(linkIn(lane(page, "In Arbeit"), CAMPAIGN)).toBeAttached();
});
