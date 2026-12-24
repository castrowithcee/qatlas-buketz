import { randomUUID } from "node:crypto";
import { devices, type Locator, type Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, openBeside, test } from "./fixtures";

type Member = {
  project: { id: string; path: string };
  workspace: { id: string };
};

async function addPage(
  page: Page,
  { project, workspace }: Member,
  content: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Auswahl", type, content },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return {
    path: `${project.path}/dokumentation/${id}`,
    markdown: async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
  };
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const saved = (page: Page) =>
  expect(page.getByText("Vom Server bestätigt")).toBeVisible();
const bar = (page: Page) =>
  page.getByRole("toolbar", { name: "Text formatieren" });
const convert = (scope: Locator) =>
  scope.getByRole("button", { name: /^Umwandeln in/ });
const entry = (page: Page, name: string) =>
  page
    .getByRole("menu", { name: "Umwandeln in" })
    .getByRole("menuitemradio", { name, exact: true });
/** The key for shortcuts on the system that the browser says it runs on. */
const modifier = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";

/** Chromium ignores Home right after a click, and the cursor of somebody else that arrives may undo it. */
const toStart = (page: Page) =>
  expect(async () => {
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Home");
    expect(await page.evaluate(() => getSelection()?.anchorOffset)).toBe(0);
  }).toPass();

/** Drags the mouse from the beginning of one element to the end of another one. */
async function drag(page: Page, from: Locator, to: Locator) {
  const start = (await from.boundingBox())!;
  const end = (await to.boundingBox())!;
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
}

test("turns several blocks selected with the mouse, and one step undoes it", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path, markdown } = await addPage(page, member, "Eins\n\nZwei");
  await page.goto(path);
  const text = field(page);
  await drag(page, text.getByText("Eins"), text.getByText("Zwei"));
  await convert(bar(page)).click();
  await entry(page, "Nummerierung").click();
  await expect(text.locator("ol li")).toHaveCount(2);
  await expect(text).toBeFocused();
  await page.keyboard.press(`${await modifier(page)}+z`);
  await expect(text.locator("ol")).toHaveCount(0);

  // A drag that starts in selected text would move it.
  await page.keyboard.press("ArrowRight");
  await expect(bar(page)).toHaveCount(0);
  await drag(page, text.getByText("Eins"), text.getByText("Zwei"));
  await bar(page).getByRole("button", { name: "Farbe" }).click();
  await page
    .getByRole("group", { name: "Textfarbe" })
    .getByRole("menuitemradio", { name: "Blau" })
    .click();
  await expect(text.locator('[data-color="blue"]')).toHaveCount(2);
  await saved(page);
  expect(await markdown()).toContain(":color[Zwei]");
});

test("turns text of a description with the keyboard alone", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(member.addTask("Auswahl"));
  const text = page.getByRole("textbox", {
    name: "Beschreibung",
    exact: true,
  });
  await expect(text).toHaveAttribute("contenteditable", "true");
  await text.focus();
  await page.keyboard.type("Ein Satz");
  await page.keyboard.press("Shift+Home");
  await expect(bar(page)).toBeVisible();
  await expect(text).toBeFocused();
  await page.keyboard.press("Alt+F10");
  await expect(convert(bar(page))).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(entry(page, "Text")).toBeFocused();
  await expect(entry(page, "Hinweis")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(text.locator("h3")).toHaveText("Ein Satz");
  await expect(text).toBeFocused();
  await page.keyboard.press(`${await modifier(page)}+z`);
  await expect(text.locator("h3")).toHaveCount(0);
  await expect(text).toHaveText("Ein Satz");
});

test("turns a line with the slash at its end", async ({ page, member }) => {
  await member.signIn();
  const { path } = await addPage(page, member, "Eine Zeile");
  await page.goto(path);
  const text = field(page);
  await text.getByText("Eine Zeile").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" /zit");
  await expect(
    page
      .getByRole("group", { name: "Umwandeln in" })
      .getByRole("option", { name: "Zitat", selected: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(text.locator("blockquote")).toHaveText("Eine Zeile");
  await page.keyboard.press(`${await modifier(page)}+z`);
  await expect(text.locator("blockquote")).toHaveCount(0);
  await expect(text).toHaveText("Eine Zeile /zit");
});

test("says why a selection over table and text cannot become a heading", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path } = await addPage(
    page,
    member,
    "| Kopf | Wert |\n|---|---|\n| a | b |\n\nDanach",
  );
  await page.goto(path);
  const text = field(page);
  await drag(page, text.getByText("Kopf"), text.getByText("Danach"));
  await convert(bar(page)).click();
  await entry(page, "Überschrift 1").click();
  await expect(
    page.getByText(
      "Eine Tabelle lässt sich nicht in eine Überschrift umwandeln.",
    ),
  ).toBeVisible();
  await expect(text.locator("table")).toHaveCount(1);
  await expect(text.locator("h3")).toHaveCount(0);
});

test("turns a paragraph that somebody else has changed meanwhile", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path } = await addPage(page, member, "Absatz");
  await page.goto(path);
  const text = field(page);
  await text.getByText("Absatz").click();
  await toStart(page);
  await page.keyboard.press("Shift+End");
  await expect(bar(page)).toBeVisible();

  const other = await openBeside(page, path);
  await field(other).getByText("Absatz").click();
  await toStart(other);
  await other.keyboard.type("Neuer ");
  await expect(text).toContainText("Neuer Absatz");

  await page.bringToFront();
  await text.focus();
  await convert(bar(page)).click();
  await entry(page, "Überschrift 1").click();
  await expect(text.locator("h3")).toHaveText("Neuer Absatz");
  await expect(field(other).locator("h3")).toHaveText("Neuer Absatz");
});

test.describe("on a phone", () => {
  test.use({
    viewport: devices["iPhone 13"].viewport,
    isMobile: true,
    hasTouch: true,
  });

  test("offers the menu in the bar over the keyboard", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const { path } = await addPage(page, member, "Wort");
    await page.goto(path);
    const text = field(page);
    await text.getByText("Wort").tap();
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Home");
    const tools = page.getByRole("toolbar", { name: "Seite bearbeiten" });
    await expect(tools.getByRole("button", { name: "Fett" })).toBeVisible();
    await expect(page.getByRole("toolbar")).toHaveCount(1);
    await convert(tools).tap();
    await entry(page, "Zitat").tap();
    await expect(text.locator("blockquote")).toHaveText("Wort");
    await expect(text).toBeFocused();
  });
});
