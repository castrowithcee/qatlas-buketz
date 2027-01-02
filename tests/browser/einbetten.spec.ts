import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import { expect, hydrated, reload, sql, test, type Member } from "./fixtures";

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const label = (page: Page) => page.locator("[data-drag-label]");
const undo = (page: Page) =>
  page.getByRole("button", { name: "Rückgängig", exact: true }).first();

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`/api/v1${path}`, {
    headers: {
      Origin: baseUrl,
      "Idempotency-Key": randomUUID(),
      ...(Buffer.isBuffer(data) && {
        "Content-Type": "application/octet-stream",
      }),
    },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}
/** Below a project or a teamspace, as `projects/<id>`. */
const addPage = (page: Page, place: string, title: string, content: string) =>
  post(page, `/${place}/pages`, {
    title,
    content,
  });
/** What the server has of the page. */
const stored = (page: Page, id: string) => async () =>
  (await page.request.get(`/api/v1/pages/${id}/content`)).text();

/** A teamspace of the member, whose pages stand in the sidebar while the knowledge is open. */
function addTeamspace({ workspace, userId }: Member, name: string) {
  const id = randomUUID();
  sql(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${id}', '${workspace.id}', '${name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${id}', '${workspace.id}', 'teamspace', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));`);
  return id;
}

/** "Team" with two pages. */
async function addTeam(page: Page, member: Member) {
  const { workspace } = member;
  const id = addTeamspace(member, "Team");
  const place = `teamspaces/${id}`;
  const plan = await addPage(page, place, "Plan", "Eins.\n\nZwei.");
  await addPage(page, place, "Urlaub", "Frei.");
  return {
    plan,
    path: `/workspaces/${workspace.id}/wissen/${id}/seiten/${plan}`,
  };
}

/** The page in the tree of the sidebar, which is folded out for that. */
async function inTree(page: Page, title: string) {
  const sidebar = page.getByRole("group", { name: "Seitenleiste" });
  const fold = sidebar.getByRole("button", { name: "Seiten von Team" });
  const link = sidebar.getByRole("link", { name: title, exact: true });
  await hydrated(fold);
  // The tree of the open page folds out by itself, maybe just before the click.
  await expect(async () => {
    if ((await fold.getAttribute("aria-expanded")) === "false") {
      await fold.click();
    }
    await expect(link).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return link;
}

/** Picks up what lies around `content`. */
async function pickUp(page: Page, content: Locator) {
  await hydrated(content);
  await content.scrollIntoViewIfNeeded();
  const entry = content.locator("xpath=ancestor::*[@data-drag-item][1]");
  // A row of the tree is picked up at its handle, anything else anywhere.
  const handle = entry.locator("[data-drag-handle]").first();
  const grip = (await handle.count()) > 0 ? handle : content;
  const from = (await grip.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  return entry;
}

/** Takes what lies around `content` and holds it over the target, `part` of its height down. */
async function dragOver(
  page: Page,
  content: Locator,
  target: Locator,
  part = 0.5,
) {
  await target.scrollIntoViewIfNeeded();
  const entry = await pickUp(page, content);
  await moveOver(page, target, part);
  await expect(entry).toHaveCSS("opacity", "0.5");
}

/** Over the area of the knowledge, whose tree then comes, and on to the page in it. */
async function dragIntoTree(page: Page, content: Locator, title: string) {
  await pickUp(page, content);
  await moveOver(
    page,
    page
      .getByRole("navigation", { name: "Bereiche", exact: true })
      .getByRole("link", { name: "Wissen", exact: true }),
  );
  const link = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: title, exact: true });
  await expect(link).toBeVisible();
  await moveOver(page, link);
}

async function moveOver(page: Page, target: Locator, part = 0.5) {
  const to = (await target.boundingBox())!;
  const x = to.x + Math.min(to.width / 2, 60);
  const y = to.y + to.height * part;
  await page.mouse.move(x, y + 3, { steps: 8 });
  await page.mouse.move(x, y, { steps: 2 });
}

test("puts a page from the tree between two blocks and takes it back", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { plan, path } = await addTeam(page, member);
  await page.goto(path);
  const lines = field(page).locator("p");
  await expect(lines).toHaveText(["Eins.", "Zwei."]);
  const link = await inTree(page, "Urlaub");

  await dragOver(page, link, lines.first(), 0.8);
  await expect(label(page)).toHaveText("Verweis hier einfügen");
  await page.mouse.up();
  await expect(
    page.getByText("Verweis auf „Urlaub“ eingefügt.", { exact: true }),
  ).toBeVisible();
  await expect(lines).toHaveText(["Eins.", /Urlaub/, "Zwei."]);
  await expect
    .poll(stored(page, plan))
    .toMatch(/Eins\.\s+\S.*Urlaub.*\s+Zwei\./);

  await undo(page).click();
  await expect(
    page.getByText("Der Verweis auf „Urlaub“ ist entfernt.", { exact: true }),
  ).toBeVisible();
  await expect(lines).toHaveText(["Eins.", "Zwei."]);
  await expect.poll(stored(page, plan)).not.toContain("Urlaub");

  // Its own page is no target, and the tree still sorts and nests.
  await dragOver(page, await inTree(page, "Plan"), lines.first(), 0.8);
  await expect(label(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await dragOver(page, link, await inTree(page, "Plan"));
  await expect(label(page)).toHaveText("Unter „Plan“ verschieben");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await reload(page);
  await expect(lines).toHaveText(["Eins.", "Zwei."]);
});

test("shows a board and a file on the page whose row they are dropped on", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { plan, path } = await addTeam(page, member);
  const { workspace, project } = member;
  await post(page, `/projects/${project.id}/boards`, { name: "Ablauf" });
  await post(
    page,
    `/projects/${project.id}/files?name=notiz.txt`,
    Buffer.from("Inhalt"),
  );
  await filesScanned(workspace.id);
  const main = page.getByRole("main");

  // Unfolded there, the tree stays so while the app is not loaded anew.
  await page.goto(path);
  await inTree(page, "Plan");
  const areas = page.getByRole("navigation", { name: "Bereiche", exact: true });
  await areas.getByRole("link", { name: "Boards", exact: true }).click();
  const board = main.getByRole("link", { name: "Ablauf" });
  await dragIntoTree(page, board, "Plan");
  await expect(label(page)).toHaveText("In „Plan“ einbetten");
  await page.mouse.up();
  await expect(
    page.getByText("„Ablauf“ in „Plan“ eingebettet.", { exact: true }),
  ).toBeVisible();
  expect(await stored(page, plan)()).toContain("::board[Ablauf]");
  await undo(page).click();
  await expect(
    page.getByText("„Ablauf“ ist nicht mehr in „Plan“ eingebettet."),
  ).toBeVisible();
  expect(await stored(page, plan)()).not.toContain("::board");

  await areas.getByRole("link", { name: "Projekte", exact: true }).click();
  await page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: project.name, exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Projektbereiche" })
    .getByRole("link", { name: "Dateien" })
    .click();
  const file = main.getByRole("link", { name: "notiz.txt" });
  await dragIntoTree(page, file, "Plan");
  await expect(label(page)).toHaveText("In „Plan“ einbetten");
  await page.mouse.up();
  await expect(
    page.getByText("„notiz.txt“ in „Plan“ eingebettet.", { exact: true }),
  ).toBeVisible();
  expect(await stored(page, plan)()).toContain("::file[notiz.txt]");
  await expect(file).toBeVisible();
});

test("embeds a board from its menu with the keyboard alone", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { plan } = await addTeam(page, member);
  const { workspace, project } = member;
  await post(page, `/projects/${project.id}/boards`, { name: "Ablauf" });
  await page.goto(`/workspaces/${workspace.id}/boards`);

  const menu = page.getByRole("button", { name: "Aktionen für Ablauf" });
  await hydrated(menu);
  await menu.focus();
  await page.keyboard.press("Enter");
  const entry = page.getByRole("menuitem", { name: "In Seite einbetten" });
  await expect(entry).toBeVisible();
  await entry.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", {
    name: "„Ablauf“ in Seite einbetten",
  });
  await expect(
    sheet.getByRole("searchbox", { name: "Seite suchen" }),
  ).toBeFocused();
  const hit = sheet.getByRole("button", { name: /^Plan/ });
  await expect(hit).toBeVisible();
  await hit.focus();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(undo(page)).toBeVisible();
  expect(await stored(page, plan)()).toContain("::board[Ablauf]");

  await undo(page).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("„Ablauf“ ist nicht mehr in „Plan“ eingebettet."),
  ).toBeVisible();
  expect(await stored(page, plan)()).not.toContain("::board");
});

test("offers no place on a page that can only be read", async ({
  page,
  member,
}) => {
  await member.signIn();
  await addTeam(page, member);
  const archive = addTeamspace(member, "Archiv");
  const place = `teamspaces/${archive}`;
  const id = await addPage(page, place, "Nur lesen", "Eins.\n\nZwei.");
  const before = await stored(page, id)();
  sql(
    `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer') WHERE place_id = '${archive}';`,
  );
  const path = `/workspaces/${member.workspace.id}/wissen/${archive}/seiten/${id}`;
  await page.goto(path);
  const line = page.getByRole("main").getByText("Eins.", { exact: true });
  await expect(line).toBeVisible();
  await expect(field(page)).toHaveCount(0);

  await dragOver(page, await inTree(page, "Urlaub"), line, 0.8);
  await expect(label(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await expect(undo(page)).toHaveCount(0);
  expect(await stored(page, id)()).toBe(before);
});

/** Sends what a file from a file manager sends there. Whether the page took it from the browser. */
const send = (target: Locator, type: "dragover" | "drop", name: string) =>
  target.evaluate(
    (node, [kind, file]) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(
        new File(["Inhalt"], file!, { type: "text/plain" }),
      );
      const init = { bubbles: true, cancelable: true, dataTransfer };
      return !node.dispatchEvent(new DragEvent(kind!, init));
    },
    [type, name],
  );

test("attaches a file from the device dropped anywhere on a task", async ({
  page,
  member,
}) => {
  const title = `Umzug ${member.workspace.name}`;
  const path = member.addTask(title);
  await member.signIn();
  await page.goto(member.project.path);
  const link = page.getByRole("main").getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  // While it is sent it is no link yet.
  const attached = (name: string) =>
    page
      .getByRole("region", { name: "Anhänge" })
      .getByRole("link", { name, exact: true });
  const drop = async (target: Locator, name: string) => {
    await expect(
      page.getByRole("button", { name: "Hinzufügen", exact: true }).first(),
    ).toBeVisible();
    // The mark goes by itself when nothing follows, so it is asked for again.
    await expect(async () => {
      expect(await send(target, "dragover", name)).toBe(true);
      await expect(label(page)).toHaveText(`An „${title}“ anhängen`, {
        timeout: 300,
      });
    }).toPass();
    expect(await send(target, "drop", name)).toBe(true);
    await expect(label(page)).toHaveCount(0);
    await expect(attached(name)).toBeVisible();
  };
  await drop(sheet.getByRole("article"), "blatt.txt");
  await filesScanned(member.workspace.id);

  // As in reload: WebKit may be busy with a refresh of the view.
  await expect(async () => {
    await page.goto(path);
  }).toPass();
  const article = page.getByRole("main").getByRole("article").first();
  await expect(attached("blatt.txt")).toBeVisible();
  await drop(article, "seite.txt");
  await filesScanned(member.workspace.id);

  member.mayEdit(false);
  await reload(page);
  await expect(attached("seite.txt")).toBeVisible();
  // Not taken, and still the browser does not open it.
  await expect.poll(() => send(article, "dragover", "nein.txt")).toBe(true);
  await expect(label(page)).toHaveCount(0);
  expect(await send(article, "drop", "nein.txt")).toBe(true);
  await expect(attached("nein.txt")).toHaveCount(0);
});

test("puts a base on a page from its own menu", async ({ page, member }) => {
  await member.signIn();
  const { plan } = await addTeam(page, member);
  const { workspace } = member;
  const id = await post(page, `/workspaces/${workspace.id}/bases`, {
    name: "Lager",
  });
  await page.goto(`/workspaces/${workspace.id}/bases/${id}`);
  const menu = page.getByRole("button", { name: "Aktionen für Base Lager" });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "In Seite einbetten" }).click();
  const sheet = page.getByRole("dialog", {
    name: "„Lager“ in Seite einbetten",
  });
  await sheet.getByRole("button", { name: /^Plan/ }).click();
  await expect(sheet).toBeHidden();
  await expect(undo(page)).toBeVisible();
  expect(await stored(page, plan)()).toContain(`base="${id}"`);
  await undo(page).click();
  await expect(
    page.getByText("„Lager“ ist nicht mehr in „Plan“ eingebettet."),
  ).toBeVisible();
  expect(await stored(page, plan)()).not.toContain("::base");
});
