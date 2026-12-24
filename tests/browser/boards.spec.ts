import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import {
  controlService,
  expect,
  hydrated,
  reload,
  test,
  type Member,
} from "./fixtures";

type Element = Record<string, unknown> & { id: string; type: string };

const headers = () => ({ Origin: baseUrl, "Idempotency-Key": randomUUID() });

const surface = (page: Page, name = "Neues Board") =>
  page.getByRole("region", { name: `Zeichenfläche ${name}` });
const canvas = (page: Page, name?: string) =>
  surface(page, name).locator("canvas.interactive");
const saved = (page: Page) =>
  expect(page.getByText("Vom Server bestätigt")).toBeVisible();

/** The key for shortcuts on the system that the browser says it runs on. */
const modifier = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";

/** Creates a board of the project over the API. */
async function addBoard(page: Page, { project }: Member, name: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/boards`,
    { headers: headers(), data: { name } },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return id;
}

const contentOf = async (page: Page, id: string) => {
  const response = await page.request.get(`/api/v1/boards/${id}/content`);
  const file = (await response.json()) as { elements: Element[] };
  return { etag: response.headers().etag!, ...file };
};
const elementsOf = async (page: Page, id: string) =>
  (await contentOf(page, id)).elements;
const countOf = (page: Page, id: string) =>
  expect.poll(async () => (await elementsOf(page, id)).length);

/** Replaces the content, as an agent does with a whole file. */
async function replace(page: Page, id: string, elements: object[]) {
  const { etag } = await contentOf(page, id);
  const response = await page.request.put(`/api/v1/boards/${id}/content`, {
    headers: { ...headers(), "If-Match": etag },
    data: { type: "excalidraw", version: 2, elements },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Moves the held pointer as a person does. Excalidraw takes one step per frame, WebKit would get all in one. */
async function pull(page: Page, from: [number, number], by: [number, number]) {
  for (let step = 1; step <= 5; step++) {
    await page.mouse.move(
      from[0] + (by[0] * step) / 5,
      from[1] + (by[1] * step) / 5,
    );
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  }
}

/** Draws a rectangle of 150 by 100 pixels, which stays selected. On a wide screen its settings stand on the left. */
async function draw(page: Page, x: number, y: number, name?: string) {
  const area = canvas(page, name);
  await expect(area).toBeVisible();
  const box = (await area.boundingBox())!;
  await area.click({ position: { x: 20, y: box.height / 2 } });
  await page.keyboard.press("r");
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  await pull(page, [box.x + x, box.y + y], [150, 100]);
  await page.mouse.up();
}

/** Opens the board that was just created at the project and returns its ID. */
async function createAtProject(page: Page, member: Member) {
  await page.goto(`${member.project.path}/boards`);
  const create = page.getByRole("button", { name: "Erstes Board anlegen" });
  await hydrated(create);
  await create.click();
  await expect(page).toHaveURL(/\/boards\/[0-9a-f-]{36}$/);
  const field = page.getByRole("textbox", { name: "Name" });
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect(
    page.getByRole("heading", { name: "Leere Fläche" }),
  ).toBeVisible();
  return page.url().split("/").at(-1)!;
}

test("keeps what is drawn on a board of the project", async ({
  page,
  member,
}) => {
  await member.signIn();
  const id = await createAtProject(page, member);
  await draw(page, 400, 200);
  await countOf(page, id).toBe(1);
  await saved(page);
  await reload(page);
  await saved(page);
  expect((await elementsOf(page, id))[0]!.type).toBe("rectangle");
  // What is shown takes it: selected as a whole, it can be removed.
  await canvas(page).click({ position: { x: 20, y: 300 } });
  await page.keyboard.press(`${await modifier(page)}+a`);
  await page.keyboard.press("Delete");
  await countOf(page, id).toBe(0);
});

test("shows two people on a board to each other", async ({
  page,
  member,
  colleague,
  browser,
}) => {
  await member.signIn();
  const id = await createAtProject(page, member);
  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  await other.goto(page.url());

  await expect(page.getByText("Auch hier: 1")).toBeVisible();
  await expect(other.getByText("Auch hier: 1")).toBeVisible();
  await draw(other, 400, 200);
  await countOf(page, id).toBe(1);
  // Only what has arrived here can be removed here.
  await expect(
    page.getByRole("heading", { name: "Leere Fläche" }),
  ).toBeHidden();
  await canvas(page).click({ position: { x: 20, y: 300 } });
  await page.keyboard.press(`${await modifier(page)}+a`);
  await page.keyboard.press("Delete");
  await countOf(page, id).toBe(0);
  await expect(
    other.getByRole("heading", { name: "Leere Fläche" }),
  ).toBeVisible();
  await context.close();
});

test("keeps a change of others to an element that is being moved", async ({
  page,
  member,
}) => {
  let received = 0;
  page.on("websocket", (socket) =>
    socket.on("framereceived", () => (received += 1)),
  );
  await member.signIn();
  const id = await createAtProject(page, member);
  await draw(page, 400, 200);
  await countOf(page, id).toBe(1);
  await saved(page);
  const [before] = await elementsOf(page, id);

  const box = (await canvas(page).boundingBox())!;
  await page.mouse.move(box.x + 475, box.y + 250);
  await page.mouse.down();
  await pull(page, [box.x + 475, box.y + 250], [100, 0]);
  const seen = received;
  // Only the colour: the place may be stored already as far as the element was moved by then.
  const changed = await page.request.post(`/api/v1/boards/${id}/elements`, {
    headers: headers(),
    data: { change: [{ id: before!.id, backgroundColor: "#ffc9c9" }] },
  });
  expect(changed.status(), await changed.text()).toBe(200);
  await expect.poll(() => received).toBeGreaterThan(seen);
  await page.mouse.up();

  const now = expect.poll(async () => {
    const [{ x, backgroundColor }] = (await elementsOf(page, id)) as [Element];
    return { moved: Number(x) - Number(before!.x) > 50, backgroundColor };
  });
  await now.toEqual({ moved: true, backgroundColor: "#ffc9c9" });
  await page.keyboard.press(`${await modifier(page)}+z`);
  await expect
    .poll(async () => {
      const [{ x, backgroundColor }] = (await elementsOf(page, id)) as [
        Element,
      ];
      return { x, backgroundColor };
    })
    .toEqual({ x: before!.x, backgroundColor: "#ffc9c9" });
});

test("turns to reading when the right to edit ends while drawing", async ({
  page,
  member,
}) => {
  const service = await controlService(page.context());
  await member.signIn();
  const id = await createAtProject(page, member);
  await service.take();
  await draw(page, 400, 200);
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  member.mayEdit(false);
  service.giveBack();
  await expect(
    page.getByText("Du darfst dieses Board nur noch ansehen."),
  ).toBeVisible({ timeout: 45_000 });
  await countOf(page, id).toBe(0);
  await page.getByRole("button", { name: "Aktionen für Neues Board" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Link kopieren" }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Umbenennen" })).toBeHidden();
});

test("loses nothing while the service is away", async ({ page, member }) => {
  const service = await controlService(page.context());
  await member.signIn();
  const id = await createAtProject(page, member);
  await service.take();
  await draw(page, 400, 200);
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  await expect(page.getByText(/Du kannst weiterzeichnen/)).toBeVisible();
  await countOf(page, id).toBe(0);
  service.giveBack();
  // The next try may be half a minute away.
  await expect(page.getByText("Vom Server bestätigt")).toBeVisible({
    timeout: 45_000,
  });
  await countOf(page, id).toBe(1);
});

test("loads nothing from elsewhere, and the editor only on a board", async ({
  page,
  member,
}) => {
  const requests: string[] = [];
  const code: Promise<string>[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("response", (response) => {
    if (/\.(js|css)(\?|$)/.test(response.url())) {
      code.push(response.text().catch(() => ""));
    }
  });
  await member.signIn();
  const id = await addBoard(page, member, "Schrift");
  await replace(page, id, [
    {
      id: "words",
      type: "text",
      x: 0,
      y: 0,
      width: 200,
      height: 25,
      text: "Excalifont",
      originalText: "Excalifont",
      fontFamily: 5,
      fontSize: 20,
    },
  ]);
  const isOfEditor = async () =>
    requests.some((url) => url.includes("/excalidraw/")) ||
    (await Promise.all(code)).some((text) =>
      text.includes("excalidraw-container"),
    );

  await page.goto(member.project.path);
  await page
    .getByRole("navigation", { name: "Projektbereiche" })
    .getByRole("link", { name: "Boards" })
    .click();
  await expect(page.getByRole("link", { name: "Schrift" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await isOfEditor()).toBe(false);

  await page.getByRole("link", { name: "Schrift" }).click();
  await expect(canvas(page, "Schrift")).toBeVisible();
  await expect
    .poll(() => requests.some((url) => url.includes("/excalidraw/fonts/")))
    .toBe(true);
  expect(await isOfEditor()).toBe(true);
  const { host } = new URL(baseUrl);
  expect(
    requests.filter(
      (url) => /^(https?|wss?):/.test(url) && new URL(url).host !== host,
    ),
  ).toEqual([]);
});

test("removes a link that would run a script", async ({ page, member }) => {
  await member.signIn();
  const id = await addBoard(page, member, "Link");
  await replace(page, id, [
    {
      id: "box",
      type: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      link: "javascript:alert(1)",
    },
  ]);
  expect((await elementsOf(page, id))[0]!.link ?? null).toBeNull();
  await page.goto(`${member.project.path}/boards/${id}`);
  await expect(canvas(page, "Link")).toBeVisible();
  await expect(page.locator('[href^="javascript:"]')).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true });

  const isNarrow = (page: Page) =>
    expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);

  test("a board is created, drawn on and left with the finger", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const id = await createAtProject(page, member);
    await isNarrow(page);
    await draw(page, 80, 200);
    await countOf(page, id).toBe(1);

    await page.getByRole("button", { name: "Vollbild", exact: true }).tap();
    await isNarrow(page);
    await page.getByRole("button", { name: "Vollbild beenden" }).tap();
    await page.getByRole("button", { name: "Aktionen für Neues Board" }).tap();
    await expect(
      page.getByRole("menuitem", { name: "Umbenennen" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Zurück zu Boards" }).tap();
    await expect(page.getByRole("link", { name: "Neues Board" })).toBeVisible();
    await isNarrow(page);
  });
});
