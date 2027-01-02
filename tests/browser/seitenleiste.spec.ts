import type { Page } from "@playwright/test";
import { headers } from "./board";
import { expect, hydrated, reload, test } from "./fixtures";

const sidebarOf = (page: Page) =>
  page.getByRole("group", { name: "Seitenleiste" });
const areasOf = (page: Page) =>
  page.getByRole("navigation", { name: "Bereiche", exact: true });

test("follows a link into another workspace and keeps it", async ({
  page,
  member,
}) => {
  const other = member.addWorkspace();
  await member.signIn();
  const switcher = (name: string) =>
    page.getByRole("banner").getByRole("button", { name, exact: true });

  await page.goto(member.project.path);
  await expect(switcher(member.workspace.name)).toBeVisible();
  await page.goto(other.projectPath);
  await expect(switcher(other.name)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain(other.id);
  await page.goto("/hinweise");
  await expect(switcher(other.name)).toBeVisible();
});

test("creates and renames a project in the sidebar", async ({
  page,
  member,
}) => {
  const run = member.workspace.name;
  await member.signIn();
  await page.goto(member.project.path);
  const sidebar = sidebarOf(page);
  const add = sidebar.getByRole("button", { name: "Neues Projekt anlegen" });
  const field = sidebar.getByRole("textbox", { name: "Name des Projekts" });
  const link = (name: string) =>
    sidebar.getByRole("link", { name, exact: true });
  const actions = (name: string) =>
    sidebar.getByRole("button", { name: `Aktionen für ${name}`, exact: true });

  await hydrated(add);
  await add.click();
  await expect(page).not.toHaveURL(new RegExp(`${member.project.path}$`));
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Neues Projekt");
  await field.fill(`Angelegt ${run}`);
  await field.press("Enter");
  await expect(field).toBeHidden();
  await expect(link(`Angelegt ${run}`)).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { level: 1, name: `Angelegt ${run}` }),
  ).toBeVisible();

  // The menu of its row, by keyboard alone.
  await actions(`Angelegt ${run}`).focus();
  await page.keyboard.press("Enter");
  const rename = page.getByRole("menuitem", { name: "Umbenennen" });
  await expect(rename).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.type(`Angelegt neu ${run}`);
  await page.keyboard.press("Enter");
  await expect(field).toBeHidden();
  await expect(actions(`Angelegt neu ${run}`)).toBeFocused();

  // What the server holds, not only what the page shows.
  await reload(page);
  await expect(link(`Angelegt neu ${run}`)).toBeVisible();
});

test("keeps width and fold over a reload", async ({ page, member }) => {
  await member.signIn();
  await page.goto(member.project.path);
  const sidebar = sidebarOf(page);
  const grip = page.getByRole("separator", { name: "Breite der Seitenleiste" });
  const expand = page.getByRole("button", { name: "Seitenleiste ausklappen" });

  await hydrated(grip);
  await grip.focus();
  await page.keyboard.press("ArrowRight");
  await expect(grip).toHaveAttribute("aria-valuenow", "280");
  await page.getByRole("button", { name: "Seitenleiste einklappen" }).click();
  await expect(sidebar).toBeHidden();

  await reload(page);
  await expect(sidebar).toBeHidden();
  await hydrated(expand);
  await expand.click();
  await expect(grip).toHaveAttribute("aria-valuenow", "280");
});

test("offers a member no administration, but what can be read", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(member.project.path);
  const head = page.getByRole("banner");
  const gear = head.getByRole("button", { name: "Workspace ansehen" });
  await hydrated(gear);
  await expect(head.getByRole("link", { name: "Verwaltung" })).toHaveCount(0);
  await gear.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Gruppen",
    "Felder und Kataloge",
    "Anweisungen",
    "Vorlagen",
    "Export",
  ]);
  await page.getByRole("menuitem", { name: "Gruppen" }).click();
  await expect(page).toHaveURL(/\/gruppen$/);
  const collapse = page.getByRole("button", {
    name: "Seitenleiste einklappen",
  });
  await hydrated(collapse);
  await collapse.click();
  // The folded sidebar takes its own sign away.
  await expect(
    page.getByText("Nur lesen", { exact: true }).filter({ visible: true }),
  ).toHaveCount(1);
});

test("returns to the last page of an area with one click each way", async ({
  page,
  member,
}) => {
  const { workspace, project } = member;
  await member.signIn();
  const created = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    { headers: headers(), data: { title: "Merkblatt", content: "Text." } },
  );
  expect(created.status(), await created.text()).toBe(201);
  const { id, version } = await created.json();
  const inProject = `${project.path}/dokumentation/${id}`;
  const knowledge = `/workspaces/${workspace.id}/wissen`;
  const area = (name: string) =>
    areasOf(page).getByRole("link", { name, exact: true });

  await page.goto(inProject);
  await hydrated(area("Wissen"));
  await area("Wissen").click();
  await expect(page).toHaveURL(knowledge);
  await area("Projekte").click();
  await expect(page).toHaveURL(inProject);
  await area("Wissen").click();
  await expect(page).toHaveURL(knowledge);

  // A remembered page that is gone leads to the overview.
  const removed = await page.request.delete(`/api/v1/pages/${id}`, {
    headers: { ...headers(), "If-Match": String(version) },
  });
  expect(removed.status(), await removed.text()).toBe(200);
  await area("Projekte").click();
  await expect(page).toHaveURL(`/workspaces/${workspace.id}/projekte`);
});

test("shows thirteen projects without scrolling and filters them", async ({
  page,
  member,
}) => {
  // With the one of the member.
  const names = Array.from(
    { length: 12 },
    (_, at) => `Vorhaben ${String(at + 1).padStart(2, "0")}`,
  );
  for (const name of names) member.addProject(name);
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  await page.goto(member.project.path);
  const sidebar = sidebarOf(page);
  const list = sidebar.getByRole("list", { name: member.workspace.name });
  const rows = list.getByRole("link");
  await expect(rows).toHaveCount(13);
  for (const row of await rows.all()) {
    await expect(row).toBeInViewport({ ratio: 1 });
  }

  const filter = sidebar.getByRole("searchbox", { name: "Projekte filtern" });
  await hydrated(filter);
  await filter.fill("vorhaben 07");
  await expect(rows).toHaveText(["Vorhaben 07"]);
  await filter.fill("nirgends");
  await expect(sidebar.getByText("Nichts gefunden.")).toBeVisible();
  await filter.press("Escape");
  await expect(rows).toHaveCount(13);
  await filter.press("Tab");
  await expect(rows.first()).toBeFocused();
});

test("reaches every area in a narrow window", async ({ page, member }) => {
  await page.setViewportSize({ width: 830, height: 800 });
  await member.signIn();
  await page.goto(member.project.path);
  const areas = areasOf(page);
  const more = areas.getByRole("button", { name: "Mehr", exact: true });
  await hydrated(areas.getByRole("link", { name: "Projekte", exact: true }));
  for (const name of ["Projekte", "Wissen", "Bases", "Boards", "Dateien"]) {
    const link = areas.getByRole("link", { name, exact: true });
    if (await link.isVisible()) continue;
    await more.click();
    await expect(
      page.getByRole("menuitem", { name, exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("changes the workspace from Mehr on a phone", async ({ page, member }) => {
  const other = member.addWorkspace();
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(member.project.path);
  const more = page
    .getByRole("list", { name: "Menüleiste" })
    .getByRole("button", { name: /^Mehr/ });
  await hydrated(more);
  await more.click();
  const sheet = page.getByRole("dialog", { name: "Mehr" });
  await sheet.getByRole("button", { name: other.name, exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${other.id}/projekte$`));
});
