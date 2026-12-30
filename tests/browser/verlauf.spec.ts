import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import {
  addPage,
  expect,
  hydrated,
  newPageButton,
  openBeside,
  test,
} from "./fixtures";

const heading = (page: Page) =>
  page.getByRole("heading", { name: "Verlauf", exact: true });
const compared = (page: Page) =>
  page.getByRole("region", { name: "Vergleich", exact: true });
const filter = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Filter", exact: true })
    .getByRole("link", { name, exact: true });
const older = (page: Page) =>
  page.getByRole("button", { name: "Ältere Einträge laden" });

/** Writes through the API with the session of the page. */
async function write(
  page: Page,
  method: "PATCH" | "POST",
  path: string,
  data: object,
) {
  const answer = await page.request.fetch(`/api/v1/${path}`, {
    method,
    headers: {
      Origin: new URL(baseUrl).origin,
      "Idempotency-Key": randomUUID(),
    },
    data,
  });
  expect(answer.ok(), await answer.text()).toBe(true);
}

for (const width of [375, 1280]) {
  test(`compares and restores in the history of a task and comes back to it at ${width} pixels`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const first = `Entwurf ${member.workspace.name}`;
    const second = `Reinschrift ${member.workspace.name}`;
    const taskId = member.addTask(first).split("/").at(-1)!;
    await member.signIn();
    await write(page, "PATCH", `tasks/${taskId}`, {
      version: 1,
      title: second,
      priority: "high",
    });
    await write(page, "POST", `tasks/${taskId}/comments`, {
      body: "Bitte prüfen",
    });

    await page.goto(`${member.project.path}?prioritaet=high`);
    const link = page.getByRole("link", { name: second });
    await hydrated(link);
    await link.click();
    const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
    const history = sheet.getByRole("link", { name: "Verlauf", exact: true });
    await hydrated(history);
    await history.click();

    await expect(heading(page)).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/aufgaben/${taskId}/verlauf$`));
    const main = page.getByRole("main");
    const comment = main.getByText("Bitte prüfen");
    const priority = main.getByText(/^.*hat die Priorität/);
    await expect(comment).toBeVisible();
    await expect(priority).toBeVisible();
    await filter(page, "Kommentare").click();
    await expect(priority).toHaveCount(0);
    await expect(comment).toBeVisible();
    await filter(page, "Inhalt").click();
    await expect(comment).toHaveCount(0);

    // The version from before the title was changed.
    const old = main.locator('ol a[href$="von=1"]');
    await old.click();
    await expect(old).toHaveAttribute("aria-current", "true");
    const panel = compared(page);
    await expect(panel.locator("del", { hasText: first })).toBeVisible();
    await expect(panel.locator("ins", { hasText: second })).toBeVisible();
    await page
      .getByRole("link", { name: `Zurück zu ${second}`, exact: true })
      .click();
    await expect(sheet.locator('[data-tip="Titel ändern"]')).toContainText(
      second,
    );
    await sheet.getByRole("button", { name: "Schließen", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/[?&]prioritaet=high/);

    const other = await openBeside(
      page,
      `${member.project.path}/aufgaben/${taskId}/verlauf?von=1`,
    );
    await other.setViewportSize({ width, height: 800 });
    const chosen = compared(other);
    const restore = chosen.getByRole("button", {
      name: "Fassung wiederherstellen",
    });
    await hydrated(chosen.getByRole("combobox", { name: "Ältere Fassung" }));
    await chosen.getByText("Ältere Fassung wiederherstellen…").click();
    await restore.click();
    await expect(
      chosen.getByText(/^Die Fassung ist wiederhergestellt/),
    ).toBeVisible();
    if (width < 800) {
      await chosen.getByRole("link", { name: "Zur Liste" }).click();
    }
    await expect(
      other
        .getByRole("main")
        .locator('ol a[href$="von=3"]')
        .filter({ visible: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: first })).toBeVisible();
  });
}

test("leads from a history opened by its address to the whole task and forgets it with the right", async ({
  page,
  member,
}) => {
  const title = `Direkt ${member.workspace.name}`;
  const path = member.addTask(title);
  await member.signIn();
  await page.goto(`${path}/verlauf`);
  const back = page.getByRole("link", {
    name: `Zurück zu ${title}`,
    exact: true,
  });
  await hydrated(back);
  await back.click();
  const whole = page
    .getByRole("main")
    .getByRole("link", { name: "Schließen", exact: true });
  await expect(whole).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto(`${path}/verlauf`);
  await hydrated(back);
  member.mayEdit(false);
  await expect(heading(page)).toHaveCount(0);
  await expect(page.getByText(title)).toHaveCount(0);
});

test("loads every older entry once", async ({ page, member, colleague }) => {
  const title = `Lang ${member.workspace.name}`;
  const path = member.addTask(title);
  colleague.addComments(title, 75);
  await member.signIn();
  await page.goto(`${path}/verlauf?filter=kommentare`);
  const comments = page.getByRole("main").getByText(/^Später \d+$/);
  await expect(comments).toHaveCount(20);
  await hydrated(older(page));
  for (const count of [40, 60, 75]) {
    await older(page).click();
    await expect(comments).toHaveCount(count);
  }
  await expect(older(page)).toHaveCount(0);
  expect(new Set(await comments.allTextContents()).size).toBe(75);
});

test("shows what was done with a page and saves its state under a name", async ({
  page,
  member,
}) => {
  const title = `Seite ${member.workspace.name}`;
  await member.signIn();
  await page.goto(`${member.project.path}/dokumentation`);
  const add = newPageButton(page, member.project.id);
  await hydrated(add);
  await addPage(page, () => add.click(), title);
  const menu = page
    .locator("[data-single-page]")
    .getByRole("button", { name: `Aktionen für ${title}`, exact: true });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "Verlauf" }).click();

  await expect(heading(page)).toBeVisible();
  const main = page.getByRole("main");
  await expect(main.getByText(/hat die Seite angelegt$/)).toBeVisible();
  await expect(filter(page, "Kommentare")).toHaveCount(0);
  await main.getByText("Aktuellen Stand sichern").click();
  await main.getByLabel("Aktuellen Stand mit Namen sichern").fill("Abnahme");
  await main.getByRole("button", { name: "Stand sichern" }).click();
  await expect(main.getByText("Von Hand gesichert: Abnahme")).toBeVisible();

  await main
    .getByRole("link", { name: `Zurück zu ${title}`, exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/dokumentation\/[0-9a-f-]{36}$/);
});
