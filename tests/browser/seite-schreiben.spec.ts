import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, test } from "./fixtures";

type Member = {
  project: { id: string; path: string };
  workspace: { id: string };
};

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const saved = (page: Page) =>
  expect(page.getByText("Vom Server bestätigt")).toBeVisible();

/** Adds a page to the project of the member and returns the addresses of page and content. */
async function addPage(
  page: Page,
  { project, workspace }: Member,
  content: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Schreiben", type, content },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return {
    path: `${project.path}/dokumentation/${id}`,
    markdown: async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
  };
}

/** Lets the test take the service `collab` away and give it back, with everything else still there. */
async function controlService(context: BrowserContext) {
  const cuts = new Set<() => Promise<unknown>>();
  let isGone = false;
  await context.routeWebSocket(/\/collab\//, (socket) => {
    if (isGone) return socket.close({ code: 1013, reason: "later" });
    const service = socket.connectToServer();
    cuts.add(() =>
      Promise.all([
        socket.close({ code: 1012, reason: "restart" }),
        service.close(),
      ]),
    );
  });
  return {
    async take() {
      isGone = true;
      for (const cut of cuts) await cut();
      cuts.clear();
    },
    giveBack: () => void (isGone = false),
  };
}

/** Goes on at the end of the block with this text. */
async function writeAfter(page: Page, text: string, more: string) {
  await field(page).getByText(text).click();
  await page.keyboard.press("End");
  await page.keyboard.type(more);
}

test("writes at once on a page, and two windows see the same", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path, markdown } = await addPage(
    page,
    member,
    "# Erster Teil\n\nEin Anfang.",
  );
  await page.goto(path);
  const other = await page.context().newPage();
  await other.goto(path);
  await expect(field(page)).toContainText("Ein Anfang.");
  await expect(field(other)).toContainText("Ein Anfang.");

  await writeAfter(page, "Ein Anfang.", " Von links.");
  await expect(field(other)).toContainText("Von links.");
  await writeAfter(other, "Von links.", "\nVon rechts.");
  await expect(field(page)).toContainText("Von rechts.");
  await saved(page);
  await saved(other);
  expect(await markdown()).toBe(
    "# Erster Teil\n\nEin Anfang. Von links.\n\nVon rechts.\n",
  );

  // Undo takes back only what was written here.
  const isMac = await other.evaluate(() => /Mac/.test(navigator.platform));
  await other.keyboard.press(isMac ? "Meta+z" : "Control+z");
  await expect(field(page)).not.toContainText("Von rechts.");
  await expect(field(page)).toContainText("Von links.");
});

test("loses nothing without a connection, not even with a reload", async ({
  page,
  member,
}) => {
  const service = await controlService(page.context());
  await member.signIn();
  const { path, markdown } = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await expect(field(page)).toContainText("Anfang.");
  await saved(page);

  await service.take();
  await writeAfter(page, "Anfang.", " Ohne Verbindung geschrieben.");
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  await expect(page.getByText(/Du kannst weiterschreiben/)).toBeVisible();
  expect(await markdown()).toBe("Anfang.\n");

  await page.reload();
  await expect(page.getByText(/gerade nicht schreiben/)).toBeVisible();
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  await expect(page.getByText("Anfang.", { exact: true })).toBeVisible();

  service.giveBack();
  // The next try may be half a minute away.
  await expect(field(page)).toContainText(
    "Anfang. Ohne Verbindung geschrieben.",
    { timeout: 45_000 },
  );
  await saved(page);
  expect(await markdown()).toBe("Anfang. Ohne Verbindung geschrieben.\n");
});

test("shows the title of another page only to those who see it", async ({
  page,
  member,
}) => {
  await member.signIn();
  const target = await addPage(page, member, "Ziel.");
  const id = target.path.split("/").at(-1)!;
  const { path } = await addPage(page, member, `Siehe :ref[x]{page="${id}"}.`);
  await page.goto(path);
  await expect(field(page)).toContainText("Siehe Schreiben.");
});
