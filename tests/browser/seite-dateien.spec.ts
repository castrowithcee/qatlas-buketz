import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, filesScanned, psql } from "../integration/stack";
import { choosePlace, expect, openBeside, test } from "./fixtures";
import { saveMark } from "./save-mark";

/** A picture of one black pixel. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();

async function addPage(
  page: Page,
  member: { project: { id: string; path: string }; workspace: { id: string } },
  title: string,
  content = "Anfang.",
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${member.workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${member.project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title, type, content },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return `${member.project.path}/dokumentation/${id}`;
}

/** Opens the choice of a file from the slash menu at the end of the first line. */
async function choose(page: Page) {
  await field(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.type("\n/datei");
  await expect(
    page.getByRole("option", { name: "Datei anfügen" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  return page.getByRole("dialog", { name: "Datei anfügen" });
}

/** Drops files on the first line, as from a file manager. */
async function drop(
  page: Page,
  files: { name: string; type: string; size: number }[],
) {
  await field(page)
    .getByText("Anfang.")
    .evaluate((node, list) => {
      const data = new DataTransfer();
      for (const { name, type, size } of list) {
        data.items.add(new File([new Uint8Array(size)], name, { type }));
      }
      const { left, top } = node.getBoundingClientRect();
      node.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: data,
          clientX: left + 2,
          clientY: top + 2,
        }),
      );
    }, files);
}

test("attaches files to a page and offers them again", async ({
  page,
  member,
}) => {
  await member.signIn();
  const first = await addPage(page, member, "Erste");
  const second = await addPage(page, member, "Zweite");
  await page.goto(first);
  await expect(field(page)).toContainText("Anfang.");

  const sheet = await choose(page);
  await sheet.getByLabel("Dateien zum Hochladen").setInputFiles({
    name: "punkt.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(field(page).locator("figure img")).toBeVisible();
  await filesScanned(member.workspace.id);

  await drop(page, [
    { name: "eins.txt", type: "text/plain", size: 10 },
    { name: "zwei.txt", type: "text/plain", size: 10 },
    // Above the limit of an upload, which is 100 MiB unless set otherwise.
    { name: "gross.bin", type: "", size: 101 * 1024 * 1024 },
  ]);
  await expect(field(page)).toContainText("Datei: eins.txt");
  await expect(field(page)).toContainText("Datei: zwei.txt");
  await expect(page.getByText("Die Datei ist zu groß.")).toBeVisible();
  await page.getByRole("button", { name: "Verwerfen: „gross.bin“" }).click();
  await saved(page);

  // A cancelled upload never reaches the other one.
  const other = await openBeside(page, first);
  await expect(field(other)).toContainText("Datei: zwei.txt");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/files\?name=spaet/, async (route) => {
    await held;
    await route.abort().catch(() => {});
  });
  await drop(page, [{ name: "spaet.txt", type: "text/plain", size: 10 }]);
  await page.getByRole("button", { name: "Abbrechen: „spaet.txt“" }).click();
  release();
  await expect(field(page)).not.toContainText("spaet.txt");
  await expect(field(other)).not.toContainText("spaet.txt");
  await expect(field(other).locator("figure img")).toHaveCount(1);

  const beside = await openBeside(page, second);
  await expect(field(beside)).toContainText("Anfang.");
  const again = await choose(beside);
  await again.getByRole("button", { name: "punkt.png" }).click();
  await expect(field(beside).locator("figure img")).toBeVisible();

  member.mayEdit(false);
  const reader = await openBeside(page, first);
  await expect(reader.locator(".page-content img")).toBeVisible();
  await expect(field(reader)).toBeHidden();
  await expect(
    reader.getByLabel("Dateien zum Hochladen", { exact: true }),
  ).toHaveCount(0);
});

test("copies a file that another page still shows when a page moves", async ({
  page,
  member,
}) => {
  member.addProject("Ziel");
  await member.signIn();
  const response = await page.request.post(
    `/api/v1/projects/${member.project.id}/files?name=punkt.png`,
    {
      headers: {
        Origin: baseUrl,
        "Idempotency-Key": randomUUID(),
        "Content-Type": "application/octet-stream",
      },
      data: PNG,
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id: file } = (await response.json()) as { id: string };
  await filesScanned(member.workspace.id);
  const content = `::image[Punkt]{file="${file}"}`;
  const stays = await addPage(page, member, "Bleibt", content);
  await page.goto(await addPage(page, member, "Zieht um", content));
  const image = field(page).locator("figure img");
  const loaded = () =>
    expect
      .poll(() => image.evaluate((it: HTMLImageElement) => it.naturalWidth))
      .toBe(1);
  await loaded();

  await page
    .getByRole("list", { name: "Seiten" })
    .getByRole("button", { name: "Aktionen für Zieht um" })
    .click();
  await page
    .getByRole("menuitem", { name: "An anderen Ort verschieben" })
    .click();
  const sheet = page.getByRole("dialog", { name: "„Zieht um“ verschieben" });
  await choosePlace(sheet, "Neuer Ort", "Ziel");
  await sheet.getByRole("button", { name: "Weiter" }).click();
  await expect(sheet.getByText("punkt.png")).toBeVisible();
  await sheet
    .getByRole("checkbox", { name: "Für den neuen Ort kopieren" })
    .check();
  await sheet.getByRole("button", { name: "Jetzt verschieben" }).click();
  await expect(sheet).toBeHidden();
  await expect(image).not.toHaveAttribute("src", new RegExp(file));
  await loaded();

  const other = await openBeside(page, stays);
  await expect(field(other).locator("figure img")).toHaveAttribute(
    "src",
    new RegExp(file),
  );

  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(page).toHaveURL(new RegExp(member.project.path));
  await loaded();
});
