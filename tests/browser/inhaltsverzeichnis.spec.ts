import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";
import { saveMark } from "./save-mark";

type Member = {
  project: { id: string; path: string };
  workspace: { id: string };
};

const filler = Array.from(
  { length: 12 },
  (_, index) => `Absatz ${index + 1}. ${"Ein Satz zum Lesen. ".repeat(8)}`,
).join("\n\n");
const section = (heading: string) => `${heading}\n\n${filler}`;
const LONG = [
  section("## Zweck"),
  section("### Ablauf"),
  `:::details[Mehr dazu]\n### Ablauf\n\nIm zugeklappten Abschnitt.\n:::\n\n${filler}`,
  section("## Kontakt"),
].join("\n\n");

/** Adds a page to the project of the member and returns its address. */
async function addPage(page: Page, { project }: Member, content: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Handbuch", content },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return `${project.path}/dokumentation/${id}`;
}

const outline = (page: Page) =>
  page.getByRole("navigation", { name: "Inhaltsverzeichnis" });
const lines = (page: Page) =>
  page.getByRole("button", { name: "Inhaltsverzeichnis zeigen" });
const entry = (page: Page, name: string, nth = 0) =>
  outline(page).getByRole("link", { name, exact: true }).nth(nth);
const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });

/** The heading that the address names stands at the top of the window, below the bar that is there on a computer. */
async function expectAtTop(page: Page, name: string) {
  await expect(page).toHaveURL(/#block-[a-z0-9]{12}$/);
  const target = page.locator(new URL(page.url()).hash);
  await expect(target).toHaveText(name);
  const bar = await page.evaluate(
    () =>
      parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) ||
      0,
  );
  await expect
    .poll(async () => (await target.boundingBox())?.y ?? -1)
    .toBeLessThan(bar + 100);
  expect((await target.boundingBox())!.y).toBeGreaterThanOrEqual(bar);
  return target;
}

test("shows where one reads and leads to another section", async ({
  page,
  member,
}) => {
  await member.signIn();
  const path = await addPage(page, member, LONG);
  member.mayEdit(false);
  await page.goto(path);
  await hydrated(lines(page));
  await expect(field(page)).toHaveCount(0);

  // With the mouse.
  await lines(page).hover();
  await expect(outline(page).getByRole("link")).toHaveCount(4);
  await expect(entry(page, "Zweck")).toHaveAttribute(
    "aria-current",
    "location",
  );
  await entry(page, "Ablauf").click();
  await expect(await expectAtTop(page, "Ablauf")).toBeFocused();
  const first = page.url();
  // The page has moved below the pointer, and the list may be somewhere else now.
  await page.mouse.move(300, 300);
  await expect(outline(page).getByRole("link")).toHaveCount(0);
  await lines(page).hover();
  await expect(entry(page, "Ablauf")).toHaveAttribute(
    "aria-current",
    "location",
  );
  await page.mouse.move(300, 300);
  await expect(outline(page).getByRole("link")).toHaveCount(0);

  // With the keyboard, to the second one of the same name in a closed section.
  await expect(page.getByText("Im zugeklappten Abschnitt.")).toBeHidden();
  await lines(page).focus();
  await page.keyboard.press("Enter");
  await expect(entry(page, "Ablauf")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(await expectAtTop(page, "Ablauf")).toBeFocused();
  await expect(page.getByText("Im zugeklappten Abschnitt.")).toBeVisible();
  expect(page.url()).not.toBe(first);
  await expect(outline(page).getByRole("link")).toHaveCount(0);

  // Escape only closes it.
  await lines(page).focus();
  await expect(entry(page, "Zweck")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(entry(page, "Zweck")).toHaveCount(0);
  await expect(lines(page)).toBeFocused();

  // The address leads there again.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expectAtTop(other, "Ablauf");
  await expect(other.getByText("Im zugeklappten Abschnitt.")).toBeVisible();
});

test("follows what is written, with the same addresses", async ({
  page,
  member,
}) => {
  await member.signIn();
  const path = await addPage(page, member, LONG);
  await page.goto(path);
  await expect(field(page)).toBeVisible();
  await lines(page).hover();
  await page.getByRole("button", { name: "Anheften" }).click();
  await expect(lines(page)).toHaveCount(0);

  const other = await page.context().newPage();
  await other.goto(path);
  await expect(field(other)).toBeVisible();
  await field(other).getByRole("heading", { name: "Zweck" }).click();
  await other.keyboard.press("End");
  await other.keyboard.type(" und Ziel");
  await expect(entry(page, "Zweck und Ziel")).toBeVisible();

  await entry(page, "Ablauf", 1).click();
  await expectAtTop(page, "Ablauf");
  await expect(page.getByText("Im zugeklappten Abschnitt.")).toBeVisible();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Neuer ");
  await expect(entry(other, "Neuer Ablauf")).toBeVisible();
  await expect(saveMark(page)).toBeAttached();

  // Stays pinned on this device, and the address is the one of who only reads.
  member.mayEdit(false);
  const reader = await page.context().newPage();
  await reader.goto(page.url());
  await expect(field(reader)).toHaveCount(0);
  await expect(entry(reader, "Kontakt")).toBeVisible();
  await expectAtTop(reader, "Neuer Ablauf");

  // Without room for tree, text and column only the lines are left.
  await reader.setViewportSize({ width: 900, height: 720 });
  await expect(lines(reader)).toBeVisible();
  await expect(entry(reader, "Kontakt")).toHaveCount(0);
});

test("opens in a sheet on a phone", async ({ page, member }) => {
  await member.signIn();
  const path = await addPage(page, member, LONG);
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(path);
  await expect(field(page)).toBeVisible();
  await expect(lines(page)).toBeHidden();
  const button = page.getByRole("button", {
    name: "Inhaltsverzeichnis",
    exact: true,
  });
  await expect(button).toBeInViewport();
  // It is still there in the middle of the page.
  await page.evaluate(() => window.scrollTo(0, 1500));
  await expect(button).toBeInViewport({ ratio: 1 });
  await button.click();
  const sheet = page.getByRole("dialog", { name: "Auf dieser Seite" });
  await sheet.getByRole("link", { name: "Ablauf" }).last().click();
  await expect(sheet).toBeHidden();
  await expectAtTop(page, "Ablauf");
  await expect(page.getByText("Im zugeklappten Abschnitt.")).toBeVisible();
});

test("scrolls in itself with many headings and is not there with few", async ({
  page,
  member,
}) => {
  await member.signIn();
  const many = Array.from(
    { length: 200 },
    (_, index) => `## Kapitel ${index + 1}\n\nText.`,
  );
  const path = await addPage(page, member, many.join("\n\n"));
  const short = await addPage(page, member, "# Eins\n\n## Zwei");
  member.mayEdit(false);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
  await hydrated(lines(page));
  await expect(lines(page)).toBeInViewport({ ratio: 1 });
  await lines(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  const last = entry(page, "Kapitel 200");
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  for (let step = 0; step < 50; step++) await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  // Without an animation it is there at once.
  const target = page.locator(new URL(page.url()).hash);
  await expect(target).toHaveText("Kapitel 150");
  expect((await target.boundingBox())!.y).toBeLessThan(100);
  // The list opens at the current one.
  await lines(page).focus();
  await expect(entry(page, "Kapitel 150")).toBeInViewport({ ratio: 1 });

  await page.goto(short);
  await expect(page.getByRole("heading", { name: "Zwei" })).toBeVisible();
  await expect(outline(page)).toHaveCount(0);
});
