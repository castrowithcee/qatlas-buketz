import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";
import { SCREENS } from "./save-mark";

const add = (page: Page) =>
  page
    .getByRole("main")
    .getByRole("button", { name: "Eigenschaft", exact: true });
const line = (page: Page) =>
  page.getByRole("main").locator('[data-property="Erneut prüfen"]');
const value = (page: Page) =>
  line(page).locator('[data-tip="Erneut prüfen ändern"]');

for (const { screen, size } of SCREENS) {
  test(`sets a day, is told when it has come and checks the page, on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    await member.signIn();
    const title = `Preisliste ${screen}`;
    const response = await page.request.post(
      `/api/v1/projects/${member.project.id}/pages`,
      {
        headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
        data: { title, content: "Ein Anfang." },
      },
    );
    expect(response.status(), await response.text()).toBe(201);
    const { id } = (await response.json()) as { id: string };
    const path = `${member.project.path}/dokumentation/${id}`;

    await page.goto(path);
    await hydrated(add(page));
    await expect(line(page)).toHaveCount(0);
    if (screen === "a computer") {
      await page.getByRole("heading", { level: 1 }).hover();
    }
    await add(page).click();
    await page
      .getByRole("menuitem", { name: "Erneut prüfen", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "30 Tagen" }).click();
    await expect(value(page)).toContainText("Geprüft bis");
    if (screen === "a phone") {
      expect((await value(page).boundingBox())!.height).toBeGreaterThanOrEqual(
        44,
      );
    }

    sql(`UPDATE app.page_review SET since = current_date - 31, due_on = current_date - 1 WHERE page_id = '${id}';
SELECT app.tell_page_reviews(now());`);
    await goTo(page, "/hinweise");
    const note = page
      .getByRole("main")
      .getByRole("link", { name: new RegExp(title) });
    await hydrated(note);
    await note.click();
    await expect(value(page)).toContainText("Fällig seit");
    await value(page).click();
    await page
      .getByRole("menuitem", { name: "Jetzt geprüft, in 30 Tagen wieder" })
      .click();
    await expect(value(page)).toContainText("Geprüft bis");
    await reload(page);
    await expect(value(page)).toContainText("Geprüft bis");

    // From the list itself as well.
    sql(`UPDATE app.page_review SET since = current_date - 32, due_on = current_date - 2 WHERE page_id = '${id}';
SELECT app.tell_page_reviews(now());`);
    await goTo(page, "/hinweise");
    const check = page.getByRole("button", { name: "Jetzt geprüft" });
    await hydrated(check);
    await check.click();
    await expect(check).toHaveCount(0);
  });
}
