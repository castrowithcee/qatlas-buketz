import type { Page } from "@playwright/test";
import { addPage, expect, hydrated, reload, test } from "./fixtures";

// Every test has its own account, which sees nothing of the others, so plain words are unique.

const hits = (page: Page) =>
  page.getByRole("list", { name: "Treffer" }).locator("[data-hit]");
const field = (page: Page) =>
  page.getByRole("textbox", { name: "Alles durchsuchen" });
/** What a hit of a task has before its title. */
const SHORT_ID = /^[A-Z0-9]{2,6}-\d+ /;
const taskSheet = (page: Page) =>
  page.getByRole("dialog", { name: "Aufgabe", exact: true });

test("finds and opens a task with Strg+K alone", async ({ page, member }) => {
  member.addTask("Fundus eins");
  member.addTask("Fundus zwei");
  member.addTask("Anderes");
  await member.signIn();
  await page.goto(member.project.path);
  const entry = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name: /^Suchen/ });
  // Before the effects of the page, so the first key may come early; it counts all the same.
  await hydrated(entry);

  const dialog = page.getByRole("dialog", { name: "Suchen", exact: true });
  const input = dialog.getByRole("combobox", { name: "Alles durchsuchen" });
  await entry.focus();
  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();

  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await page.keyboard.type("Fundus");
  const options = dialog.getByRole("option");
  await expect(options).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  const hit = (await options.nth(1).locator("[data-hit]").textContent())!;
  const title = hit.replace(SHORT_ID, "");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/aufgaben\//);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
});

test("finds a person with Strg+K alone and opens the conversation", async ({
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  await page.goto("/suche");
  await hydrated(field(page));
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Suchen", exact: true });
  await expect(
    dialog.getByRole("combobox", { name: "Alles durchsuchen" }),
  ).toBeFocused();
  // Four letters are enough, and nothing else is called that.
  await page.keyboard.type(colleague.name.slice(0, 4));
  const option = dialog.getByRole("option").first();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await expect(option).toContainText(colleague.name);
  await expect(option).toContainText("Mitglied");
  await expect(option).toContainText(member.project.name);
  await expect(option).toContainText("Nachricht schreiben");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: `Nachricht an ${colleague.name}` }),
  ).toBeFocused();
});

test("filters by a person who is searched for", async ({
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  await page.goto("/suche");
  const filter = page
    .getByRole("group", { name: "Filter" })
    .getByRole("button", { name: "Person", exact: true });
  await hydrated(filter);
  // The page puts the focus there once, which would take the key from the filter.
  await expect(field(page)).toBeFocused();
  await filter.press("Enter");
  await expect(
    page.getByRole("searchbox", { name: "Person durchsuchen" }),
  ).toBeFocused();
  await page.keyboard.type(colleague.name);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`person=${colleague.userId}`));
  await page.keyboard.press("Escape");
  await reload(page);
  await expect(
    page.getByRole("button", { name: `Person: ${colleague.name}` }),
  ).toBeVisible();
});

test("keeps term and filter through opening, going back and reloading", async ({
  page,
  member,
}) => {
  const address = member.addTask("Fundus");
  await member.signIn();
  await page.goto("/suche");
  const input = field(page);
  await hydrated(input);
  await expect(input).toBeFocused();
  await page.keyboard.type("Fundus");
  await expect(page).toHaveURL(/\?q=Fundus$/);
  const only = page.getByRole("button", { name: "Nur im Titel" });
  await only.press("Enter");
  await expect(page).toHaveURL(/\?q=Fundus&titel=1$/);
  await expect(hits(page)).toHaveCount(1);

  await input.press("ArrowDown");
  await expect(hits(page)).toBeFocused();
  await page.keyboard.press("Enter");
  const sheet = taskSheet(page);
  await expect(
    sheet.getByRole("heading", { name: "Fundus", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  // Beside the hits, not in their place.
  const hit = (await hits(page).boundingBox())!;
  expect(hit.x).toBeLessThan((await sheet.boundingBox())!.x);

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/suche\?q=Fundus&titel=1$/);

  await hits(page).press("Enter");
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(input).toHaveValue("Fundus");

  await reload(page);
  await expect(input).toHaveValue("Fundus");
  await expect(only).toHaveAttribute("aria-pressed", "true");
  await expect(hits(page)).toHaveCount(1);
});

/** Holds the answers for the term "Alpha" back until they are let go. */
async function delayAlpha(page: Page, pathname: string) {
  let ask = () => {};
  let letGo = () => {};
  let deliver = () => {};
  const asked = new Promise<void>((resolve) => (ask = resolve));
  const gate = new Promise<void>((resolve) => (letGo = resolve));
  const delivered = new Promise<void>((resolve) => (deliver = resolve));
  await page.route(
    (url) => url.pathname === pathname && url.searchParams.get("q") === "Alpha",
    async (route) => {
      const response = await route.fetch();
      ask();
      await gate;
      // The page may have given the request up.
      await route.fulfill({ response }).catch(() => {});
      deliver();
    },
  );
  return {
    asked,
    async release() {
      letGo();
      await delivered;
      // A further round to the server, so that a late answer would have shown.
      await page.evaluate(() => fetch("/api/v1/me").then((r) => r.text()));
    },
  };
}

test("shows the hits of the last input when an earlier answer comes late", async ({
  page,
  member,
}) => {
  member.addTask("Alpha");
  member.addTask("Beta");
  await member.signIn();
  await page.goto("/suche");
  await hydrated(field(page));

  const onPage = await delayAlpha(page, "/suche");
  await field(page).fill("Alpha");
  await onPage.asked;
  await field(page).fill("Beta");
  await expect(page).toHaveURL(/\?q=Beta$/);
  await expect(hits(page)).toHaveText([/^Aufgabe: \S+-\d+ Beta$/]);
  await onPage.release();
  await expect(hits(page)).toHaveText([/^Aufgabe: \S+-\d+ Beta$/]);
  await expect(page).toHaveURL(/\?q=Beta$/);
  await expect(field(page)).toHaveValue("Beta");

  const quick = await delayAlpha(page, "/api/v1/search");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Suchen", exact: true });
  const input = dialog.getByRole("combobox", { name: "Alles durchsuchen" });
  await input.fill("Alpha");
  await quick.asked;
  await input.fill("Beta");
  const options = dialog.getByRole("option").locator("[data-hit]");
  await expect(options).toHaveText([/^\S+-\d+ Beta$/]);
  await quick.release();
  await expect(options).toHaveText([/^\S+-\d+ Beta$/]);
});

test("restores a deleted task where it was", async ({ page, member }) => {
  const address = member.addTask("Verloren");
  member.deleteTask("Verloren");
  await member.signIn();
  await page.goto("/papierkorb");
  const restore = page
    .getByRole("list", { name: "Treffer" })
    .getByRole("button", { name: "Wiederherstellen: Verloren", exact: true });
  await hydrated(restore);
  await restore.click();
  await expect(hits(page)).toHaveCount(0);
  await expect(
    page.getByText(`„Verloren“ in „${member.project.name}“ wiederhergestellt.`),
  ).toBeVisible();
  await page.getByRole("link", { name: "Öffnen", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(
    page.getByRole("heading", { name: "Verloren", exact: true }),
  ).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  /** Nothing to scroll sideways, also with text twice as large, which stays until the next load. */
  async function expectToFit(page: Page) {
    for (const size of ["100%", "200%"]) {
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value;
      }, size);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        )
        .toBeLessThanOrEqual(0);
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
  }

  test("finds a person and leads to a common place", async ({
    page,
    member,
    colleague,
  }) => {
    await member.signIn();
    await page.goto(member.project.path);
    const more = page
      .getByRole("list", { name: "Menüleiste" })
      .getByRole("button", { name: /^Mehr/ });
    await hydrated(more);
    await more.tap();
    await page
      .getByRole("dialog", { name: "Mehr" })
      .getByRole("link", { name: "Suchen", exact: true })
      .tap();
    await hydrated(field(page));
    await field(page).fill(colleague.name);
    await page.getByRole("button", { name: /^Personen 1$/ }).tap();
    await expect(page).toHaveURL(/art=personen/);
    await expect(hits(page)).toHaveText([`Person: ${colleague.name}`]);
    await expectToFit(page);
    await page
      .getByRole("list", { name: "Treffer" })
      .getByRole("link", { name: member.project.name })
      .tap();
    await expect(page).toHaveURL(new RegExp(member.project.path));
  });

  test("reaches the search and restores a page elsewhere from the trash", async ({
    page,
    member,
  }) => {
    const second = `Zweites ${member.workspace.name}`;
    const goal = member.addProject(second);
    await member.signIn();
    await page.goto(`${member.project.path}/dokumentation`);
    const add = page.getByRole("button", { name: "Erste Seite anlegen" });
    await hydrated(add);
    await addPage(page, () => add.tap(), "Verlegt");
    const heading = page.getByRole("heading", { name: "Verlegt", exact: true });
    member.deletePage("Verlegt");
    // By its link: WebKit drops a load that a script starts while the page still refreshes.
    const bar = page.getByRole("list", { name: "Menüleiste" });
    const more = bar.getByRole("button", { name: /^Mehr/ });
    await hydrated(more);
    await more.tap();
    await page
      .getByRole("dialog", { name: "Mehr" })
      .getByRole("link", { name: "Suchen", exact: true })
      .tap();
    await expect(page).toHaveURL(/\/suche$/);
    await expect(field(page)).toBeVisible();
    await expectToFit(page);

    await hydrated(more);
    await more.tap();
    await page
      .getByRole("dialog", { name: "Mehr" })
      .getByRole("link", { name: "Papierkorb", exact: true })
      .tap();
    const elsewhere = page.getByRole("button", {
      name: "An anderem Ort wiederherstellen: Verlegt",
    });
    await hydrated(elsewhere);
    await expectToFit(page);
    await elsewhere.tap();
    await page.getByRole("menuitem", { name: second, exact: true }).tap();
    const sheet = page.getByRole("dialog", {
      name: "„Verlegt“ wiederherstellen",
    });
    await expect(sheet.getByText(`Kommt nach „${second}“.`)).toBeVisible();
    await expect(sheet.getByText("Niemand kommt neu dazu.")).toBeVisible();
    await expectToFit(page);
    await sheet.getByRole("button", { name: "Jetzt wiederherstellen" }).tap();
    await expect(
      page.getByText(`„Verlegt“ in „${second}“ wiederhergestellt.`),
    ).toBeVisible();
    await expect(hits(page)).toHaveCount(0);
    await page.getByRole("link", { name: "Öffnen", exact: true }).tap();
    await expect(page).toHaveURL(new RegExp(`${goal.path}/dokumentation/`));
    await expect(heading).toBeVisible();
  });
});
