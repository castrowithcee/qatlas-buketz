import type { Page } from "@playwright/test";
import { expect, hydrated, sql, test } from "./fixtures";
import { SCREENS, saveMark } from "./save-mark";

/** Saves the typed text and waits for the server. */
async function write(page: Page, value: string) {
  const field = page.getByRole("textbox", { name: "Anweisungen" });
  await field.fill(value);
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(saveMark(page)).toBeAttached();
  await expect(field).toHaveValue(value);
}

for (const { screen, size } of SCREENS) {
  test(`writes, compares and restores instructions on ${screen}`, async ({
    page,
    member,
  }) => {
    sql(
      `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${member.project.id}' AND user_id = '${member.userId}';`,
    );
    await page.setViewportSize(size);
    await member.signIn();
    await page.goto(`${member.project.path}/einstellungen/anweisungen`);
    const field = page.getByRole("textbox", { name: "Anweisungen" });
    await hydrated(field);

    await write(page, "Antworte kurz.");
    await write(page, "Antworte ausführlich.");

    const versions = page.getByText("Frühere Fassungen", { exact: true });
    await versions.click();
    await page
      .getByRole("button", { name: "Fassung 1 vergleichen", exact: true })
      .click();
    await expect(page.getByRole("region", { name: "Vorher" })).toContainText(
      "Antworte kurz.",
    );
    await page.getByText("Fassung 1 wiederherstellen…").click();
    await page
      .getByRole("button", { name: "Fassung wiederherstellen", exact: true })
      .click();
    await expect(field).toHaveValue("Antworte kurz.");
    await expect(
      page.getByRole("list", { name: "Fassungen" }).getByRole("listitem"),
    ).toHaveCount(3);
  });
}

test("shows a member who only reads the instructions without a field", async ({
  page,
  member,
}) => {
  sql(
    `INSERT INTO app.instructions (workspace_id, text) VALUES ('${member.workspace.id}', 'Nur zum Lesen.');`,
  );
  await member.signIn();
  await page.goto(
    `/workspaces/${member.workspace.id}/einstellungen/anweisungen`,
  );
  await expect(page.getByText("Nur zum Lesen.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Anweisungen" })).toHaveCount(
    0,
  );
});
