import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";

const shortIdOf = (address: string) =>
  psql(
    "postgres",
    `SELECT p.code || '-' || n.number FROM app.task_number n JOIN app.project p ON p.id = n.project_id
      WHERE n.task_id = '${address.split("/").at(-1)}'`,
  ).trim();

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`/api/v1${path}`, {
    headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
    data,
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { id: string };
}

const modifier = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";

test("a short id in a comment leads to the task", async ({ page, member }) => {
  const address = member.addTask("Wartung");
  const shortId = shortIdOf(address);
  const at = member.addTask("Besprechung");
  await member.signIn();
  await page.goto(at);

  const field = page.getByRole("textbox", { name: /Neuer Kommentar/ });
  await expect(field).toHaveAttribute("contenteditable", "true");
  await field.pressSequentially(`Danach ${shortId} und NIX-99`);
  // Already while it is written.
  await expect(field.getByRole("link", { name: shortId })).toBeVisible();
  await page.getByRole("button", { name: "Senden", exact: true }).click();

  const shown = page
    .getByRole("listitem")
    .filter({ hasText: "Danach" })
    .locator("[data-markdown]");
  await expect(shown).toHaveText(`Danach ${shortId} und NIX-99`);
  const link = shown.getByRole("link");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute("title", /^Wartung · /);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(page.getByRole("heading", { name: "Wartung" })).toBeVisible();
});

test("a short id on a page is a link while the text stays text", async ({
  page,
  context,
  member,
}) => {
  const address = member.addTask("Wartung");
  const shortId = shortIdOf(address);
  await member.signIn();
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${member.workspace.id}' AND active LIMIT 1`,
  ).trim();
  const { id } = await post(page, `/projects/${member.project.id}/pages`, {
    title: "Plan",
    type,
    content: `Zuerst ${shortId}.\n\nDann`,
  });
  await page.goto(`${member.project.path}/dokumentation/${id}`);
  const text = page.getByRole("textbox", { name: "Inhalt der Seite" });
  const links = text.getByRole("link", { name: shortId });
  await expect(links).toHaveCount(1);

  await text.getByText("Dann", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${shortId}`);
  await expect(links).toHaveCount(2);
  // The cursor stayed behind it.
  await page.keyboard.type("0");
  await expect(links).toHaveCount(1);
  await page.keyboard.press("Backspace");
  await expect(links).toHaveCount(2);
  await expect
    .poll(async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
    )
    .toBe(`Zuerst ${shortId}.\n\nDann ${shortId}\n`);

  // A click stays in the text and offers the way, with the key it opens at once.
  await links.first().click();
  await expect(page).toHaveURL(new RegExp(`/dokumentation/${id}$`));
  const open = page
    .getByRole("toolbar", { name: "Darstellung des Links" })
    .getByRole("button", { name: "Öffnen" });
  await hydrated(open);
  for (const go of [
    () => open.click(),
    async () => links.first().click({ modifiers: [await modifier(page)] }),
  ]) {
    const opened = context.waitForEvent("page");
    await go();
    const other = await opened;
    await expect(other).toHaveURL(new RegExp(`${address}$`));
    await expect(other.getByRole("heading", { name: "Wartung" })).toBeVisible();
    await other.close();
  }
});
