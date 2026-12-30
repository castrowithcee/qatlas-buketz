import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { listOf } from "./choose-option";
import { expect, hydrated, reload, test } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

type Member = { project: { id: string; path: string } };

/** Adds a page without any type to the project of the member and returns its address. */
async function addPage(page: Page, { project }: Member, title: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title, content: "Ein Anfang." },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return `${project.path}/dokumentation/${id}`;
}

const add = (page: Page) =>
  page.getByRole("main").getByRole("button", {
    name: "Eigenschaft",
    exact: true,
  });
const line = (page: Page) =>
  page.getByRole("main").locator('[data-property="Etiketten"]');
const value = (page: Page) =>
  line(page).locator('[data-tip="Etiketten ändern"]');
const hits = (page: Page) =>
  page.getByRole("list", { name: "Treffer" }).locator("[data-hit]");
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** Chooses in the list that "Etiketten" in the open menu leads to, and closes it. */
async function choose(page: Page, names: string[]) {
  await page.getByRole("menuitem", { name: "Etiketten", exact: true }).click();
  const list = await listOf(value(page));
  for (const name of names) {
    await list.getByRole("option", { name, exact: true }).click();
    await expect(value(page)).toContainText(name);
  }
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(value(page)).toBeFocused();
  await expect(saveMark(line(page))).toBeAttached();
}

for (const { screen, size } of SCREENS) {
  test(`sets labels below the title and from the menu, and finds the page by them, on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    member.addLabel("Keller");
    member.addLabel("Dach");
    await member.signIn();
    await addPage(page, member, "Ohne Farbe");
    const path = await addPage(page, member, "Umbau");
    await page.goto(path);
    await hydrated(add(page));
    await expect(line(page)).toHaveCount(0);
    if (screen === "a computer") {
      await expect(add(page)).toHaveCSS("opacity", "0");
      await page.getByRole("heading", { level: 1 }).hover();
    } else {
      expect((await add(page).boundingBox())!.height).toBeGreaterThanOrEqual(
        44,
      );
    }
    await expect(add(page)).toHaveCSS("opacity", "1");
    await add(page).click();
    await choose(page, ["Keller"]);

    await page
      .locator("[data-single-page]")
      .getByRole("button", { name: "Aktionen für Umbau", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Eigenschaft hinzufügen" })
      .click();
    await choose(page, ["Dach"]);

    await reload(page);
    await expect(value(page)).toContainText("Keller");
    await expect(value(page)).toContainText("Dach");
    await expect(page.getByText(/noch nicht gespeichert/)).toHaveCount(0);

    await page.goto("/suche?art=seiten");
    await expect(hits(page)).toHaveCount(2);
    const filter = page
      .getByRole("group", { name: "Filter" })
      .getByRole("button", { name: /^Etikett/ });
    await hydrated(filter);
    await filter.click();
    await page.getByRole("menuitemcheckbox", { name: "Keller" }).click();
    await expect(page).toHaveURL(/\?art=seiten&etikett=[0-9a-f-]{36}$/);
    await expect(hits(page)).toHaveCount(1);
    await expect(hits(page)).toContainText("Umbau");
    await page.keyboard.press("Escape");
    await expect(filter).toHaveText("Etikett: Keller");
    await page.getByRole("button", { name: "Zurücksetzen" }).click();
    await expect(hits(page)).toHaveCount(2);
  });
}

test("shows readers the labels as ways to the search, on a narrow phone too", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const names = [
    "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen",
    "Ein langer Name aus mehreren Wörtern, der nicht in eine Zeile passt",
    ...Array.from({ length: 8 }, (_, n) => `Etikett ${n + 1}`),
  ];
  for (const name of names) member.addLabel(name);
  await member.signIn();
  await page.goto(await addPage(page, member, "Umbau"));
  await hydrated(add(page));
  await add(page).click();
  // So many can be searched.
  await page.getByRole("menuitem", { name: "Etiketten", exact: true }).click();
  const list = await listOf(value(page));
  await expect(list.getByRole("searchbox")).toBeFocused();
  for (const name of names) {
    await list.getByRole("option", { name, exact: true }).click();
    await expect(value(page)).toContainText(name);
  }
  await page.keyboard.press("Escape");
  await expect(saveMark(line(page))).toBeAttached();
  expect(await overflow(page)).toBe(0);
  const box = (await line(page).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360);

  member.mayEdit(false);
  await reload(page);
  await expect(line(page).getByRole("link")).toHaveCount(names.length);
  await expect(line(page).getByRole("button")).toHaveCount(0);
  await expect(add(page)).toHaveCount(0);
  expect(await overflow(page)).toBe(0);
  await line(page).getByRole("link", { name: "Etikett 3" }).click();
  await expect(page).toHaveURL(/\/suche\?art=seiten&etikett=[0-9a-f-]{36}$/);
  await expect(hits(page)).toHaveCount(1);
});
