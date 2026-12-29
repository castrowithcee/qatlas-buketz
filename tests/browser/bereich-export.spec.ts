import { buffer } from "node:stream/consumers";
import { baseUrl } from "../integration/stack";
import { addPerson } from "./choose-option";
import { expect, hydrated, reload, test } from "./fixtures";

test("exports the own area, and nobody invited finds it", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  await page.goto(member.project.path);
  const entry = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: "Persönlicher Bereich" });
  await hydrated(entry);
  await entry.click();
  await expect(page).toHaveURL(/\/persoenlich\/[0-9a-f-]{36}$/);
  const area = new URL(page.url()).pathname;

  await page.getByRole("link", { name: "Exportieren" }).click();
  await expect(page).toHaveURL(`${baseUrl}${area}/export`);
  const create = page.getByRole("button", { name: "Export erstellen" });
  await hydrated(create);
  await create.press("Enter");
  // The page follows the worker by itself.
  const download = page.getByRole("link", { name: "Herunterladen" });
  await expect(download).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Der Export ist bereit.")).toBeVisible();
  await expect(page.getByText(/abrufbar bis/)).toBeVisible();

  const started = page.waitForEvent("download");
  await download.click();
  const archive = await buffer(await (await started).createReadStream());
  expect(archive.subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");

  // On a phone the way to it lies below the overview.
  await page.setViewportSize({ width: 375, height: 700 });
  await expect(async () => {
    await page.goto(area);
  }).toPass();
  await page.getByRole("link", { name: "Exportieren" }).click();
  await expect(page).toHaveURL(`${baseUrl}${area}/export`);
  await reload(page);
  await expect(download).toBeVisible();

  await page.goto(`${area}/einstellungen/personen`);
  const who = page.getByRole("button", { name: "Person hinzufügen" });
  await hydrated(who);
  await addPerson(who, colleague.name.slice(0, 12));
  await page.getByRole("button", { name: "Zugriff bestätigen" }).press("Enter");
  await expect(page.getByText("Person hinzugefügt.")).toBeVisible();

  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  await other.goto(area);
  await expect(other.getByText("hat dich eingeladen.")).toBeVisible();
  await expect(other.getByRole("link", { name: "Exportieren" })).toHaveCount(0);
  await other.goto(`${area}/export`);
  await expect(other.getByText("Diese Adresse gibt es nicht")).toBeVisible();
  const content = await other.request.get(
    `/api/v1/workspaces/${member.workspace.id}/personal-area/export/content`,
  );
  expect(content.status()).toBe(404);
  await context.close();
});
