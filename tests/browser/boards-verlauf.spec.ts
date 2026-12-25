import { randomUUID } from "node:crypto";
import { buffer } from "node:stream/consumers";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, goTo, hydrated, type Member, test } from "./fixtures";

type Element = Record<string, unknown> & { id: string };

const headers = () => ({ Origin: baseUrl, "Idempotency-Key": randomUUID() });

const box = (id: string, extra: object = {}): Element => ({
  id,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 150,
  height: 100,
  ...extra,
});

const drawing = (elements: object[]) =>
  Buffer.from(
    JSON.stringify({ type: "excalidraw", version: 2, elements }),
    "utf8",
  );

async function addBoard(page: Page, { project }: Member, name: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/boards`,
    { headers: headers(), data: { name } },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

const contentOf = async (page: Page, id: string) => {
  const response = await page.request.get(`/api/v1/boards/${id}/content`);
  const file = (await response.json()) as { elements: Element[] };
  return { etag: response.headers().etag!, ...file };
};
const countOf = (page: Page, id: string) =>
  expect.poll(async () => (await contentOf(page, id)).elements.length);

async function replace(page: Page, id: string, elements: object[]) {
  const { etag } = await contentOf(page, id);
  const response = await page.request.put(`/api/v1/boards/${id}/content`, {
    headers: { ...headers(), "If-Match": etag },
    data: { type: "excalidraw", version: 2, elements },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function saveVersion(page: Page, id: string, name: string) {
  const response = await page.request.post(`/api/v1/boards/${id}/versions`, {
    headers: headers(),
    data: { name },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { number: number }).number;
}

const menu = async (page: Page, board: string, entry: string) => {
  const button = page.getByRole("button", { name: `Aktionen für ${board}` });
  await hydrated(button);
  await button.click();
  await page.getByRole("menuitem", { name: entry }).click();
};

const isLoaded = (page: Page, name: string | RegExp) =>
  expect
    .poll(() =>
      page
        .getByRole("img", { name })
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);

test("shows the versions of a board and restores one into an open board", async ({
  page,
  member,
  context,
}) => {
  await member.signIn();
  const id = await addBoard(page, member, "Kästen");
  await replace(page, id, [box("one")]);
  const first = await saveVersion(page, id, "Ein Kasten");
  await replace(page, id, [box("one"), box("two", { x: 200 })]);
  await saveVersion(page, id, "Zwei Kästen");

  const open = await context.newPage();
  let received = 0;
  open.on("websocket", (socket) =>
    socket.on("framereceived", () => (received += 1)),
  );
  await open.goto(`${member.project.path}/boards/${id}`);
  await expect(
    open.getByRole("region", { name: "Zeichenfläche Kästen" }),
  ).toBeVisible();

  await goTo(page, `${member.project.path}/boards/${id}`);
  await page.getByRole("link", { name: "Verlauf", exact: true }).click();
  await expect(page).toHaveURL(/\/verlauf$/);
  await isLoaded(page, /^Fassung vom /);
  await page.getByRole("link", { name: /Ein Kasten/ }).click();
  await expect(page).toHaveURL(new RegExp(`fassung=${first}$`));
  await isLoaded(page, /^Board in der Fassung vom /);
  const seen = received;
  await page.getByText("Diese Fassung wiederherstellen…").click();
  await page.getByRole("button", { name: "Fassung wiederherstellen" }).click();
  await expect(
    page.getByText("Die Fassung ist wiederhergestellt."),
  ).toBeVisible({ timeout: 15_000 });
  await countOf(page, id).toBe(1);

  // Copied as a whole in the other window, which shows without a reload what is there now.
  await expect.poll(() => received).toBeGreaterThan(seen);
  const area = open.locator("canvas.interactive");
  await open.bringToFront();
  await area.click({ position: { x: 20, y: 300 } });
  const modifier = (await open.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";
  await open.keyboard.press(`${modifier}+a`);
  await open.keyboard.press(`${modifier}+d`);
  await countOf(page, id).toBe(2);
});

test("reads a file into a board without a link that would run a script", async ({
  page,
  member,
}) => {
  await member.signIn();
  const id = await addBoard(page, member, "Einlesen");
  await page.goto(`${member.project.path}/boards/${id}`);
  await menu(page, "Einlesen", "Datei einlesen");
  await page.getByLabel("Datei (.excalidraw)").setInputFiles({
    name: "boese.excalidraw",
    mimeType: "application/json",
    buffer: drawing([box("evil", { link: "javascript:alert(1)" })]),
  });
  await isLoaded(page, "Vorschau der Datei");
  await page.getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByText("Datei eingelesen.")).toBeVisible();
  const { elements } = await contentOf(page, id);
  expect(elements.map((element) => element.id)).toEqual(["evil"]);
  expect(elements[0]!.link ?? null).toBeNull();
});

test("makes a board from a file, and none from a broken one", async ({
  page,
  member,
}) => {
  await member.signIn();
  await addBoard(page, member, "Schon da");
  await page.goto(`${member.project.path}/boards`);
  const input = page.getByLabel("Board aus .excalidraw-Datei anlegen");
  await hydrated(page.getByRole("button", { name: "Board aus Datei" }));
  await input.setInputFiles({
    name: "kaputt.excalidraw",
    mimeType: "application/json",
    buffer: Buffer.from("{"),
  });
  await expect(
    page.getByText("Das ist keine gültige .excalidraw-Datei."),
  ).toBeVisible();
  await input.setInputFiles({
    name: "Lageplan.excalidraw",
    mimeType: "application/json",
    buffer: drawing([box("one")]),
  });
  await expect(page).toHaveURL(/\/boards\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Lageplan" })).toBeVisible();
  await countOf(page, page.url().split("/").at(-1)!).toBe(1);
});

test("downloads a board as a file, as SVG and as PNG", async ({
  page,
  member,
}) => {
  await member.signIn();
  const id = await addBoard(page, member, "Ausgabe");
  await replace(page, id, [box("one")]);
  await page.goto(`${member.project.path}/boards`);

  async function downloaded(entry: string) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      menu(page, "Ausgabe", entry),
    ]);
    const bytes = await buffer(await download.createReadStream());
    return { name: download.suggestedFilename(), bytes };
  }

  const file = await downloaded("Als .excalidraw herunterladen");
  expect(file.name).toBe("Ausgabe.excalidraw");
  expect(JSON.parse(file.bytes.toString()).elements).toHaveLength(1);
  const svg = await downloaded("Als SVG herunterladen");
  expect(svg.name).toBe("Ausgabe.svg");
  expect(svg.bytes.toString()).toMatch(/^<svg /);
  const png = await downloaded("Als PNG herunterladen");
  expect(png.name).toBe("Ausgabe.png");
  expect([...png.bytes.subarray(0, 8)]).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  // Width and height stand at the start of the header: twice the box with its padding.
  expect(png.bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(300);
  expect(png.bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(200);
});
