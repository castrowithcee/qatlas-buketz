import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, openBeside, sql, test } from "./fixtures";
import { saveMark } from "./save-mark";

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();

const paste = (target: Locator, text: string) =>
  target.evaluate((element, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    const init = { clipboardData, bubbles: true, cancelable: true };
    element.dispatchEvent(new ClipboardEvent("paste", init));
  }, text);

test("turns a pasted address into a chip or card", async ({ page, member }) => {
  const hosts = new Set<string>();
  page
    .context()
    .on("request", (request) => hosts.add(new URL(request.url()).host));
  await member.signIn();
  const { workspace, project } = member;
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const addPage = async (title: string) => {
    const response = await page.request.post(
      `/api/v1/projects/${project.id}/pages`,
      {
        headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
        data: { title, type, content: "Anfang." },
      },
    );
    expect(response.status(), await response.text()).toBe(201);
    const { id } = (await response.json()) as { id: string };
    return { id, path: `${project.path}/dokumentation/${id}` };
  };
  const target = await addPage("Ziel");
  const { path } = await addPage("Quelle");
  await page.goto(path);
  await field(page).getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");

  await paste(field(page), `${baseUrl}${target.path}`);
  await expect(
    field(page).getByRole("link", { name: "Ziel", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");

  const address = `http://linkvorschau-site/page?run=${randomUUID()}`;
  await paste(field(page), address);
  await page.getByRole("button", { name: "Karte", exact: true }).click();
  const card = field(page).locator('[data-block="bookmark"]');
  await expect(card).toContainText("Test <b>page</b>", { timeout: 45_000 });
  await expect(card).toContainText("linkvorschau-site");
  await expect(card.locator('img[data-part="image"]')).toBeVisible();
  // The menu makes room for what has arrived.
  const menu = page.getByRole("toolbar", { name: "Darstellung des Links" });
  await expect
    .poll(async () => {
      const at = (await card.boundingBox())!;
      const box = (await menu.boundingBox())!;
      return box.y >= at.y + at.height || box.y + box.height <= at.y;
    })
    .toBe(true);
  await saved(page);

  await page.keyboard.press("Enter");
  await paste(field(page), "http://linkvorschau-site/redirect");
  const mod = (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";
  const plain = field(page).getByText("http://linkvorschau-site/redirect", {
    exact: true,
  });
  await page.keyboard.press(`${mod}+z`);
  await expect(plain).toBeVisible();
  // As long as it is a chip, it is a link.
  await expect(
    field(page).locator('a[href="http://linkvorschau-site/redirect"]'),
  ).toHaveCount(0);
  await page.keyboard.press(`${mod}+z`);
  await expect(plain).toHaveCount(0);
  await saved(page);

  // Behind two cards at the end of the page writing goes on below them.
  await paste(field(page), address);
  await page.getByRole("button", { name: "Karte", exact: true }).click();
  await expect(card).toHaveCount(2);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ende");
  await expect(field(page).locator(":scope > p").last()).toHaveText("Ende");
  await saved(page);

  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${member.userId}', true);
UPDATE app.page SET title = 'Neues Ziel' WHERE id = '${target.id}';
COMMIT;`);
  const other = await openBeside(page, path);
  await expect(
    field(other).getByRole("link", { name: "Neues Ziel", exact: true }),
  ).toBeVisible();

  expect(
    [...hosts].filter((host) => host && host !== new URL(baseUrl).host),
  ).toEqual([]);
});
