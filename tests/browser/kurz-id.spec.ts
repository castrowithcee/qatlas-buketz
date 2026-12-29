import type { Page } from "@playwright/test";
import { psql } from "../integration/stack";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

const sizes = [
  { name: "on a computer", viewport: { width: 1280, height: 800 } },
  { name: "on a phone", viewport: { width: 375, height: 760 } },
];

const copyButton = (page: Page, shortId: string) =>
  page
    .getByRole("main")
    .getByRole("button", { name: `Nummer ${shortId} kopieren` });

async function findByShortId(page: Page, shortId: string, address: string) {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Suchen", exact: true });
  await dialog
    .getByRole("combobox", { name: "Alles durchsuchen" })
    .fill(shortId);
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(page.getByRole("heading", { name: "Wartung" })).toBeVisible();
}

for (const { name, viewport } of sizes) {
  test(`shows, copies, finds and hides the short id ${name}`, async ({
    page,
    context,
    member,
  }) => {
    await page.setViewportSize(viewport);
    // Not every browser lets a test read the clipboard of the system.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copied = text;
          },
        },
      });
    });
    sql(`UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager')
 WHERE place_id = '${member.project.id}' AND user_id = '${member.userId}';`);
    const address = member.addTask("Wartung");
    const shortId = psql(
      "postgres",
      `SELECT p.code || '-' || n.number FROM app.task_number n
         JOIN app.project p ON p.id = n.project_id
        WHERE p.id = '${member.project.id}'`,
    ).trim();
    await member.signIn();
    await page.goto(member.project.path);

    const button = copyButton(page, shortId);
    await hydrated(button);
    await button.click();
    await expect(page.locator("html")).toHaveAttribute("data-copied", shortId);
    await expect(page.getByText(`${shortId} kopiert`)).toBeVisible();
    // Copying does not open the task.
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
    await findByShortId(page, shortId, address);

    // The list stays open while the settings change in another tab.
    const list = await context.newPage();
    await list.setViewportSize(viewport);
    await list.goto(member.project.path);
    await expect(copyButton(list, shortId)).toBeVisible();

    await page.goto(`${member.project.path}/einstellungen`);
    const code = page.getByRole("textbox", { name: "Kürzel" });
    await hydrated(code);
    await code.fill("neu1");
    await code.press("Enter");
    const renamed = shortId.replace(/^.*-/, "NEU1-");
    await expect(copyButton(list, renamed)).toBeVisible();

    const shown = page.getByRole("switch", { name: "Nummern zeigen" });
    await shown.click();
    await expect(shown).toHaveAttribute("aria-checked", "false");
    await expect(copyButton(list, renamed)).toHaveCount(0);
    await expect(
      list.getByRole("main").getByRole("link", { name: "Wartung" }),
    ).toBeVisible();
    await list.close();

    await goTo(page, member.project.path);
    await expect(copyButton(page, renamed)).toHaveCount(0);
    await hydrated(
      page.getByRole("main").getByRole("link", { name: "Wartung" }),
    );
    await findByShortId(page, renamed, address);
  });
}
